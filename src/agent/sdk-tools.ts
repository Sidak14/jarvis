import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import type { z } from "zod";
import type { SdkDeps } from "./sdk";

// The only file that loads the SDK at run time (sdk.ts takes these as arguments, so its tests need no Claude Code).

export const sdkQuery: SdkDeps["query"] = (args) => query(args);

export const sdkMcpServer: SdkDeps["mcpServer"] = (tools, run) =>
  createSdkMcpServer({
    name: "jarvis",
    version: "1.0.0",
    alwaysLoad: true,
    tools: tools.map((t) =>
      tool(t.name, t.description, (t.schema as z.ZodObject).shape, async (args) => ({ content: [{ type: "text" as const, text: await run(t, args) }] })),
    ),
  });
