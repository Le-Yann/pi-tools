import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text, VStack, type AutocompleteItem } from "@earendil-works/pi-tui";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

interface QualityCheckConfig {
  enabled: boolean;
  timeoutMs: number;
  maxOutputChars: number;
  /** extension de fichier -> liste de commandes (chaque commande = argv sans shell) */
  linters: Record<string, string[][]>;
  /** binaire -> motifs (globs `*`) de fichiers de config projet. Si aucun motif n'est trouvé
   * en remontant les répertoires depuis le fichier linté, la commande est sautée (1 warning
   * par session). Clé absente, `false` ou `[]` : pas de garde-fou, le linter tourne tel quel. */
  requiresConfig?: Record<string, string[]>;
}

const DEFAULT_LINTERS: Record<string, string[][]> = {
  py: [["ruff", "check", "--output-format=concise", "{file}"]],
  sh: [["shellcheck", "{file}"]],
  bash: [["shellcheck", "{file}"]],
  sql: [["sqlfluff", "lint", "--dialect", "ansi", "{file}"]],
  lua: [["luacheck", "--no-color", "--codes", "--ranges", "{file}"]],
  md: [["markdownlint-cli2", "{file}"]],
  ts: [["eslint", "{file}"]],
  tsx: [["eslint", "{file}"]],
  js: [["eslint", "{file}"]],
  mjs: [["eslint", "{file}"]],
  cjs: [["eslint", "{file}"]],
};

const DEFAULTS: QualityCheckConfig = {
  enabled: true,
  timeoutMs: 10_000,
  maxOutputChars: 4000,
  linters: DEFAULT_LINTERS,
  // eslint 9+/10 exige une flat config : sans elle il sort en erreur (exit 2) sur chaque
  // écriture. Le garde-fou ne lance le lint que si un eslint.config.* existe à proximité.
  requiresConfig: { eslint: ["eslint.config.*"] },
};

/** Ordre de fusion : du plus général au plus spécifique — le dernier appliqué l'emporte (env > local > global). */
function configPaths(cwd: string): string[] {
  const paths: string[] = [];
  paths.push(path.join(process.env.HOME || "", ".pi", "quality-check.json")); // global
  paths.push(path.join(cwd, ".pi", "quality-check.json")); // local au projet
  if (process.env.PI_QUALITY_CHECK_CONFIG) paths.push(process.env.PI_QUALITY_CHECK_CONFIG); // env
  return paths;
}

/** Retire les commentaires JSONC (lignes // et blocs C-style) trouvés hors des strings.
 * Les strings (échappes \\" et \\ inclus) sont recopiées telles quelles : un // à l'intérieur
 * d'une string n'est pas un commentaire. */
function stripJsonComments(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === '"') {
      out += c;
      for (i++; i < n; i++) {
        out += src[i];
        if (src[i] === "\\") { if (i + 1 < n) out += src[++i]!; continue; }
        if (src[i] === '"') break;
      }
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      for (i += 2; i < n && !(src[i] === "*" && src[i + 1] === "/"); i++) {}
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Glob simple (`*`) -> RegExp ancrée, matchée sur le basename uniquement. */
function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
}

/** Remonte des répertoires depuis `start` jusqu'à la racine ; true si un basename matche un motif. */
function findConfigNear(start: string, patterns: RegExp[]): boolean {
  let dir = start;
  for (;;) {
    let entries: string[] = [];
    try { entries = fs.readdirSync(dir); } catch { /* illisible : on continue de remonter */ }
    if (entries.some((e) => patterns.some((re) => re.test(e)))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return false;
}

/** Fusion superficielle : chaque fichier trouvé écrase les précédents, clé par clé. */
function loadConfig(cwd: string): QualityCheckConfig {
  const cfg: QualityCheckConfig = structuredClone(DEFAULTS);
  for (const p of configPaths(cwd)) {
    try {
      const raw = fs.readFileSync(p, "utf-8");
      let user: any;
      try {
        user = JSON.parse(raw);
      } catch {
        user = JSON.parse(stripJsonComments(raw)); // commentaires JSONC acceptés
      }
      if (typeof user.enabled === "boolean") cfg.enabled = user.enabled;
      if (typeof user.timeoutMs === "number") cfg.timeoutMs = user.timeoutMs;
      if (typeof user.maxOutputChars === "number") cfg.maxOutputChars = user.maxOutputChars;
      if (user.linters && typeof user.linters === "object") {
        // une clé à [] ou false désactive cette extension de fichier
        for (const [ext, cmds] of Object.entries(user.linters as Record<string, string[][] | false>)) {
          if (cmds === false || (Array.isArray(cmds) && cmds.length === 0)) delete cfg.linters[ext];
          else if (Array.isArray(cmds)) cfg.linters[ext] = cmds;
        }
      }
      if (user.requiresConfig && typeof user.requiresConfig === "object") {
        // false ou [] retire le garde-fou d'un binaire (il tourne alors tel quel)
        const rc = (cfg.requiresConfig ??= {});
        for (const [bin, patterns] of Object.entries(user.requiresConfig as Record<string, string[] | false>)) {
          if (patterns === false || (Array.isArray(patterns) && patterns.length === 0)) delete rc[bin];
          else if (Array.isArray(patterns)) rc[bin] = patterns;
        }
      }
    } catch {
      // fichier absent ou illisible : on garde ce qu'on a (graceful degradation)
    }
  }
  return cfg;
}

interface LinterResult {
  bin: string;
  output: string;
  exitCode: number | null;
  timedOut: boolean;
  notFound: boolean;
}

function runLinter(argv: string[], timeoutMs: number): Promise<LinterResult> {
  return new Promise((resolve) => {
    const [bin, ...args] = argv;
    let child;
    try {
      child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ bin, output: String(err), exitCode: null, timedOut: false, notFound: true });
      return;
    }
    let output = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout?.on("data", (d: Buffer) => (output += d));
    child.stderr?.on("data", (d: Buffer) => (output += d));
    child.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ bin, output: err.code === "ENOENT" ? "" : String(err), exitCode: null, timedOut: false, notFound: err.code === "ENOENT" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ bin, output: output.trim(), exitCode: code, timedOut, notFound: false });
    });
  });
}

/** SHA-256 du fichier, ou "" si illisible — sert à détecter qu'un linter a modifié le fichier. */
function fileHash(p: string): string {
  try {
    return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
  } catch {
    return "";
  }
}

/** Sonde un binaire : renvoie sa version (premier numéro trouvé) ou null s'il est absent. */
async function probeBin(bin: string, timeoutMs: number): Promise<string | null> {
  const res = await runLinter([bin, "--version"], timeoutMs);
  if (res.notFound) return null;
  const m = res.output.match(/\d+\.\d+(?:\.\d+)?/);
  return m ? m[0] : "present";
}

/** Sonde en parallèle tous les linters configurés, regroupés par binaire. */
async function probeLinters(cfg: QualityCheckConfig): Promise<{ bin: string; exts: string[]; version: string | null }[]> {
  const bins = new Map<string, string[]>();
  for (const [ext, cmds] of Object.entries(cfg.linters)) {
    for (const spec of cmds) {
      const bin = spec[0];
      if (!bin) continue;
      const list = bins.get(bin) ?? [];
      if (!list.includes(ext)) list.push(ext);
      bins.set(bin, list);
    }
  }
  return Promise.all(
    [...bins.entries()].map(async ([bin, exts]) => ({ bin, exts, version: await probeBin(bin, cfg.timeoutMs) })),
  );
}

export default function (pi: ExtensionAPI) {
  let absenceReported = false; // notification agrégée des binaires absents déjà émise (pas de spam)
  const skippedConfigs = new Set<string>(); // binaires déjà signalés sans config projet (pas de spam)

  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName !== "edit" && event.toolName !== "write") return;
    if (event.isError) return; // l'outil a échoué : rien à linter
    const rawPath = (event.input as { path?: string } | undefined)?.path;
    if (!rawPath) return;

    const cwd = ctx.cwd || process.cwd();
    const cfg = loadConfig(cwd);
    if (!cfg.enabled) return;

    const file = path.isAbsolute(rawPath) ? rawPath : path.resolve(cwd, rawPath);
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return;

    const ext = path.extname(file).slice(1).toLowerCase();
    const cmds = cfg.linters[ext];
    if (!cmds || cmds.length === 0) return;

    const sections: string[] = [];
    const failing: string[] = [];
    let ran = 0;
    const hashBefore = fileHash(file);
    for (const spec of cmds) {
      // garde-fou « config projet requise » : saute le linter si aucun fichier de config
      // n'est trouvé en remontant depuis le fichier (un unique warning par binaire/session)
      const bin = spec[0] ?? "";
      const hints = bin ? cfg.requiresConfig?.[bin] : undefined;
      if (hints && hints.length > 0 && !findConfigNear(path.dirname(file), hints.map(globToRegExp))) {
        if (!skippedConfigs.has(bin)) {
          skippedConfigs.add(bin);
          ctx.ui.notify(`quality-check: linter "${bin}" skipped — no config file found (expected: ${hints.join(", ")})`, "warning");
        }
        continue;
      }
      const argv = spec.map((a) => a.replaceAll("{file}", file));
      const res = await runLinter(argv, cfg.timeoutMs);
      if (res.notFound) {
        if (!absenceReported) {
          absenceReported = true;
          // une seule notification par session : on sonde toute la config pour lister tous les absents d'un coup
          const probes = await probeLinters(cfg);
          const absent = probes.filter((p) => !p.version).map((p) => p.bin);
          ctx.ui.notify(`quality-check: ${absent.length} linter${absent.length === 1 ? "" : "s"} not found (${absent.join(", ")}) — checks skipped`, "warning");
        }
        continue;
      }
      ran++;
      if (res.timedOut) {
        failing.push(res.bin);
        sections.push(`⏱ ${res.bin}: timeout after ${cfg.timeoutMs}ms`);
      } else if (res.output || res.exitCode !== 0) {
        if (res.exitCode !== 0) failing.push(res.bin);
        const out = !res.output
          ? "(no output)"
          : res.output.length > cfg.maxOutputChars
            ? res.output.slice(0, cfg.maxOutputChars) + "\n… (truncated)"
            : res.output;
        sections.push(res.exitCode === 0 ? `${res.bin}:\n${out}` : `${res.bin} (exit ${res.exitCode}):\n${out}`);
      }
    }

    if (ran === 0) return; // aucun linter disponible : on ne dérange pas
    const hashAfter = fileHash(file);
    const modified = hashBefore !== "" && hashAfter !== "" && hashAfter !== hashBefore;
    const status = failing.length > 0 ? `problems (${failing.join(", ")})` : "OK";
    const note = modified ? " — autofix modified the file (re-read before editing)" : "";
    const text = [`quality-check: ${status}${note}`, ...sections].join("\n\n");
    return { content: [...(event.content ?? []), { type: "text" as const, text }] };
  });

  // Affichage TUI : la ligne de qualité est visible par l'utilisateur, pas seulement par le modèle.
  // On enveloppe le renderer natif d'edit/write plutôt que de le remplacer.
  pi.registerToolRenderer((toolName, next) => {
    if (toolName !== "edit" && toolName !== "write") return next();
    const base = next();
    return {
      ...base,
      renderResult(result: any, options: any, theme: any, context: any) {
        const baseComp = base?.renderResult ? base.renderResult(result, options, theme, context) : undefined;
        const blocks = (result?.content ?? []).filter(
          (b: any) => b?.type === "text" && typeof b.text === "string" && b.text.startsWith("quality-check"),
        );
        if (blocks.length === 0) return baseComp;

        let text = "";
        for (const b of blocks) {
          const lines = b.text.split("\n");
          const ok = lines[0].startsWith("quality-check: OK");
          const modified = lines[0].includes("autofix");
          const color = !ok ? "error" : modified ? "warning" : "success";
          const hint = options?.expanded ? "" : theme.fg("muted", " (ctrl+o to expand results)");
          text += theme.fg(color, lines[0]) + hint;
          if (options?.expanded) {
            for (const line of lines.slice(1)) {
              if (line.trim()) text += `\n${theme.fg("dim", line)}`;
            }
          }
          text += "\n";
        }

        const mine = new Text(text.replace(/\n$/, ""), 0, 0);
        return baseComp ? new VStack([baseComp, mine]) : mine;
      },
    };
  });

  // Commande /quality-check : menu (health | init) ou sous-commande directe.
  pi.registerCommand("quality-check", {
    description: "quality-check: health (linters present/absent) · init (create local config)",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const items = (["health", "init"] as const).filter((s) => s.startsWith(prefix)).map((s) => ({ value: s, label: s }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      let sub = args.trim().toLowerCase();
      if (!sub) {
        const choice = await ctx.ui.select("quality-check :", ["health", "init"]);
        if (!choice) return;
        sub = choice;
      }
      if (sub === "health") {
        const probes = await probeLinters(loadConfig(ctx.cwd));
        const parts = probes.map((p) => `${p.bin} ${p.version ? `✓ ${p.version}` : "✗ absent"} (${p.exts.join(", ")})`);
        ctx.ui.notify(`quality-check health: ${parts.join(" · ")}`, "info");
      } else if (sub === "init") {
        // config locale au projet : c'est elle qui aidera l'utilisateur à démarrer ici
        const target = path.join(ctx.cwd, ".pi", "quality-check.json");
        if (fs.existsSync(target)) {
          const ok = await ctx.ui.confirm("quality-check init", `${target} already exists — overwrite?`);
          if (!ok) return;
        }
        const probes = await probeLinters(DEFAULTS);
        const present: string[] = [];
        const presentExts: string[] = [];
        const absent: string[] = [];
        const absentBins: string[] = [];
        for (const p of probes) {
          if (p.version) {
            for (const ext of p.exts) {
              const cmds = DEFAULT_LINTERS[ext];
              if (cmds) {
                present.push(`    ${JSON.stringify(ext)}: ${JSON.stringify(cmds)}`);
                presentExts.push(ext);
              }
            }
          } else {
            // linter absent : ligne commentée (JSONC), à décommenter après installation
            const ext = p.exts[0];
            const cmds = ext ? DEFAULT_LINTERS[ext] : undefined;
            const sample = cmds ? `${JSON.stringify(ext)}: ${JSON.stringify(cmds)}` : `"${p.bin}"`;
            absent.push(`    // ${sample}  // ${p.bin} absent — installe-le puis décommente`);
            absentBins.push(p.bin);
          }
        }
        const lines = [
          "// quality-check — config locale générée par `/quality-check init`.",
          "// Commentaires // et /* */ acceptés dans cette config (JSONC).",
          "{",
          '  "linters": {',
          ...present.map((l, i) => (i < present.length - 1 ? `${l},` : l)),
          ...absent,
          "  }",
          "}",
        ];
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${lines.join("\n")}\n`);
        const summary = presentExts.join(", ") || "none";
        ctx.ui.notify(`quality-check init: wrote ${target} (${summary}${absentBins.length ? `; absent: ${absentBins.join(", ")}` : ""})`, "info");
      } else {
        ctx.ui.notify(`quality-check: unknown subcommand "${sub}" — use health or init`, "warning");
      }
    },
  });
}