/**
 * A dependency-free Standard Schema (https://standardschema.dev) for flat objects of string fields.
 * CopilotKit v2 accepts any Standard Schema with a JSON Schema export for tool parameters,
 * so the package does not need zod.
 */

export interface StringField {
  description: string;
  required?: boolean;
}

export interface JsonObjectSchema {
  type: 'object';
  properties: Record<string, { type: 'string'; description: string }>;
  required: string[];
  additionalProperties: false;
}

type Issue = { message: string; path?: PropertyKey[] };
type Result<T> = { value: T } | { issues: Issue[] };

export interface MindParamsSchema<T> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: 'mind';
    readonly validate: (value: unknown) => Result<T>;
    readonly types?: { readonly input: T; readonly output: T };
    readonly jsonSchema: {
      readonly input: (options?: unknown) => Record<string, unknown>;
      readonly output: (options?: unknown) => Record<string, unknown>;
    };
  };
  /** Plain JSON Schema of the parameters. */
  readonly json: JsonObjectSchema;
  toJSONSchema(): Record<string, unknown>;
}

export function stringObject<T extends Record<string, string | undefined>>(
  fields: Record<keyof T & string, StringField>,
): MindParamsSchema<T> {
  const json: JsonObjectSchema = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };
  for (const [name, f] of Object.entries(fields) as [string, StringField][]) {
    json.properties[name] = { type: 'string', description: f.description };
    if (f.required) json.required.push(name);
  }
  const copy = () => JSON.parse(JSON.stringify(json)) as Record<string, unknown>;

  const validate = (value: unknown): Result<T> => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return { issues: [{ message: 'Expected an object' }] };
    }
    const input = value as Record<string, unknown>;
    const issues: Issue[] = [];
    const out: Record<string, string> = {};
    for (const [name, f] of Object.entries(fields) as [string, StringField][]) {
      const v = input[name];
      if (v === undefined || v === null || v === '') {
        if (f.required) issues.push({ message: `${name} is required`, path: [name] });
        continue;
      }
      if (typeof v !== 'string') {
        issues.push({ message: `${name} must be a string`, path: [name] });
        continue;
      }
      out[name] = v;
    }
    return issues.length ? { issues } : { value: out as T };
  };

  return {
    '~standard': { version: 1, vendor: 'mind', validate, jsonSchema: { input: copy, output: copy } },
    json,
    toJSONSchema: copy,
  };
}
