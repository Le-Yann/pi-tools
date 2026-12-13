import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as fs from "node:fs";
import * as path from "node:path";

interface GuardRules {
    whitelist: string[];
    blacklist: string[];
}

export default function (pi: ExtensionAPI) {
    const getGlobalPath = () => {
        const home = process.env.HOME || process.env.USERPROFILE || "";
        return path.join(home, ".pi", "guard_rules.json");
    };

    const getLocalPath = (cwd: string) => {
        if (process.env.GUARD_RULES) return path.resolve(cwd, process.env.GUARD_RULES);
        return path.join(cwd, ".pi", "guard_rules.json");
    };

    const loadRules = (filePath: string): GuardRules => {
        if (!fs.existsSync(filePath)) return { whitelist: [], blacklist: [] };
        try {
            return JSON.parse(fs.readFileSync(filePath, "utf-8"));
        } catch {
            return { whitelist: [], blacklist: [] };
        }
    };

    const saveRules = (filePath: string, rules: GuardRules) => {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(filePath, JSON.stringify(rules, null, 2));
    };

    const matchRule = (pattern: string, text: string): boolean => {
        const regexStr = "^" + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + "$";
        return new RegExp(regexStr).test(text);
    };

    // Plus une règle contient peu de '*', plus elle est précise.
    const specificity = (pattern: string): number => (pattern.match(/\*/g) || []).length;

    // La règle la plus précise gagne ; à égalité, premier trouvé (local avant global, blacklist avant whitelist).
    const decide = (ruleFiles: GuardRules[], key: string): "allow" | "block" | "none" => {
        let decision: "allow" | "block" | "none" = "none";
        let bestSpec = Infinity;
        for (const rules of ruleFiles) {
            const check = (patterns: string[], action: "allow" | "block") => {
                for (const p of patterns) {
                    if (!matchRule(p, key)) continue;
                    const spec = specificity(p);
                    if (spec < bestSpec) { decision = action; bestSpec = spec; }
                }
            };
            check(rules.blacklist, "block");
            check(rules.whitelist, "allow");
        }
        return decision;
    };

    pi.on("tool_call", async (event, ctx) => {
        const { toolName, input } = event;

        let actionValue: string;
        if (toolName === "bash" && typeof input.command === "string") {
            actionValue = input.command;
        } else if ((toolName === "edit" || toolName === "write") && typeof input.path === "string") {
            actionValue = input.path;
        } else {
            actionValue = JSON.stringify(input);
        }

        // On utilise une version nettoyée pour la clé de règle (sans sauts de ligne)
        const sanitizedActionValue = actionValue.replace(/\r?\n/g, ' ');
        const ruleKey = `${toolName}:${sanitizedActionValue}`;

        const localPath = getLocalPath(ctx.cwd);
        const globalPath = getGlobalPath();

        const localRules = loadRules(localPath);
        const globalRules = loadRules(globalPath);

        const decision = decide([localRules, globalRules], ruleKey);

        if (decision === "allow") return;
        if (decision === "block") return { block: true, reason: "Action blocked by your security rules." };

        // Mode non interactif (print/JSON) : ctx.ui est un no-op, impossible de demander.
        // On applique l'action par défaut : GUARD_DEFAULT_ACTION=allow autorise, sinon blocage (défaut).
        if (!ctx.hasUI) {
            if ((process.env.GUARD_DEFAULT_ACTION || "block").toLowerCase() === "allow") return;
            return { block: true, reason: "Blocked by guard: no rule covers this tool call in non-interactive mode (set GUARD_DEFAULT_ACTION=allow to permit)." };
        }

        const choices = ["Allow Once", "Block Once", "Whitelist (Local)", "Blacklist (Local)"];
        const res = await ctx.ui.select(`Security: ${toolName} → ${sanitizedActionValue}`, choices, { title: `The agent wants to: ${sanitizedActionValue}` });

        if (res?.includes("(Local)")) {
            const isWhite = res.includes("Whitelist");
            const rules = loadRules(getLocalPath(ctx.cwd));
            if (isWhite) rules.whitelist.push(ruleKey); else rules.blacklist.push(ruleKey);
            saveRules(getLocalPath(ctx.cwd), rules);
            if (!isWhite) {
                const reason = await ctx.ui.editor("Add a note (optional) :", "Added to blacklist.");
                return { block: true, reason: reason || "Action blocked by user." };
            }
        } else if (res === "Block Once" || !res) {
            const reason = await ctx.ui.editor("Add a note (optional) :", "Rejected by the user.");
            return { block: true, reason: reason || "Action blocked by user." };
        }
    });

    pi.registerCommand("guard", {
        description: "Manage and edit security rules",
        handler: async (args, ctx) => {
            const listChoice = await ctx.ui.select("Choose a list", ["Local Whitelist", "Local Blacklist", "Global Whitelist", "Global Blacklist"]);
            if (!listChoice) return;

            const isLocal = listChoice.includes("Local");
            const isWhite = listChoice.includes("Whitelist");
            const targetPath = isLocal ? getLocalPath(ctx.cwd) : getGlobalPath();
            const rules = loadRules(targetPath);
            const currentList = isWhite ? rules.whitelist : rules.blacklist;

            if (currentList.length === 0) {
                const listName = isLocal && isWhite ? "Local Whitelist" :
                    isLocal ? "Local Blacklist" :
                        isWhite ? "Global Whitelist" : "Global Blacklist";
                return ctx.ui.notify(`${listName} is empty.`, "warning");
            }

            const ruleToEdit = await ctx.ui.select(`Select a rule`, currentList);
            if (!ruleToEdit) return;

            const action = await ctx.ui.select(`Action for: ${ruleToEdit}`, ["Edit the rule", "Delete", "Toggle Local/Global"]);

            if (action === "Edit the rule") {
                const newVal = await ctx.ui.editor("Edit the rule (use * for wildcards):", ruleToEdit);

                if (newVal && newVal !== ruleToEdit) {
                    if (isWhite) rules.whitelist = rules.whitelist.map(r => r === ruleToEdit ? newVal : r);
                    else rules.blacklist = rules.blacklist.map(r => r === ruleToEdit ? newVal : r);
                    saveRules(targetPath, rules);
                    ctx.ui.notify("Rule updated successfully.", "success");
                }
            } else if (action === "Delete") {
                if (isWhite) rules.whitelist = rules.whitelist.filter(r => r !== ruleToEdit);
                else rules.blacklist = rules.blacklist.filter(r => r !== ruleToEdit);
                saveRules(targetPath, rules);
                ctx.ui.notify("Rule deleted.");
            } else if (action === "Toggle Local/Global") {
                const otherPath = isLocal ? getGlobalPath() : getLocalPath(ctx.cwd);
                const otherRules = loadRules(otherPath);

                if (isWhite) {
                    rules.whitelist = rules.whitelist.filter(r => r !== ruleToEdit);
                    otherRules.whitelist.push(ruleToEdit);
                } else {
                    rules.blacklist = rules.blacklist.filter(r => r !== ruleToEdit);
                    otherRules.blacklist.push(ruleToEdit);
                }
                saveRules(targetPath, rules);
                saveRules(otherPath, otherRules);
                ctx.ui.notify("Rule moved.");
            }
        }
    });
}