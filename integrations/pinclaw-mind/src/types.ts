// Server tool contract, matching plugin/src/tools/types.ts in
// github.com/Nexting-ai/nexting (MIT). Kept here so mind-memory.ts
// typechecks on its own; inside a Nexting checkout the real file is used.

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
  debug?(msg: string): void;
}

export interface ServerToolParam {
  name: string;
  type: "string" | "number" | "boolean" | "object";
  required?: boolean;
  description?: string;
}

export interface ToolExecutionContext {
  deviceId: string;
  log: Logger;
  gatewayRpc?: (method: string, params: Record<string, unknown>) => Promise<any>;
}

export interface ServerToolDef {
  name: string;
  description: string;
  parameters: ServerToolParam[];
  execute(params: Record<string, any>, context: ToolExecutionContext): Promise<string>;
}
