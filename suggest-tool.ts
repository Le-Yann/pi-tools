import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import * as fs from "node:fs";
import * as path from "node:path";

const ENV_VAR = "SUGGESTIONS_FILE";

function resolveTargetFile(): string {
  const env = process.env[ENV_VAR];
  if (env && env.trim()) {
    return path.resolve(env.trim());
  }
  return path.resolve(process.cwd(), "suggestions.txt");
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "suggest",
    label: "Suggest",
    description:
      "Append a suggestion as a single line to the suggestions file (default: suggestions.txt in the current directory; override location with the SUGGESTIONS_FILE environment variable). Recommended suggestion format: 'my suggestion +project @context'.",
    parameters: Type.Object({
      suggestion: Type.String({
        description:
          "The suggestion text, on a single line. Recommended to end with '+project' and '@context' tags (e.g. 'dark mode toggle +pi @tui').",
      }),
    }),

    async execute(_toolCallId, params) {
      const targetFile = resolveTargetFile();

      try {
        // Ensure parent directory exists
        const dir = path.dirname(targetFile);
        fs.mkdirSync(dir, { recursive: true });

        const isFirstEntry =
          !fs.existsSync(targetFile) || fs.readFileSync(targetFile, "utf8").trim().length === 0;

        const line = `${isFirstEntry ? "" : "\n"}${timestamp()}  ${params.suggestion.trim()}\n`;

        fs.appendFileSync(targetFile, line, "utf8");

        return {
          content: [{ type: "text", text: `Suggestion added to ${targetFile}` }],
          details: { file: targetFile },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: "text", text: `Failed to add suggestion to ${targetFile}: ${message}` }],
          isError: true,
        };
      }
    },
  });
}
