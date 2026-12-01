/**
 * Generates each analysis tool's MCP `outputSchema` from the TypeScript type
 * that owns its result, so the schema and the type cannot drift apart.
 *
 * The TypeScript compiler is a dev dependency, so this runs only in tests:
 * `src/tools/output-schemas.test.ts` regenerates the schemas and fails when
 * `src/tools/output-schemas.generated.ts` or a file it gathers differs. Run
 * `npm run schemas` to rewrite them after changing a result type.
 *
 * The schemas are JSON Schema that reads the same under draft-07 (the SDK's
 * Ajv default) and 2020-12 (the MCP default): `$defs` and `$ref` for named
 * types, `anyOf` for unions, `const`/`enum` for literals, and no tuple form
 * that differs between the two. Objects allow properties the type does not
 * name, so a client keeps working when a field is added.
 */

import * as path from 'node:path';
import ts from 'typescript';

/** A tool and the exported type its successful result's `data` has. */
export interface OutputTypeSource {
  tool: string;
  /** Repo-relative path of the module that exports the type. */
  file: string;
  typeName: string;
}

/**
 * The tools that return `structuredContent`, with the type that owns each
 * result. The live REW tools (`rew_api_*`) keep text-only results.
 */
export const OUTPUT_TYPE_SOURCES: readonly OutputTypeSource[] = [
  { tool: 'rew_ingest_measurement', file: 'src/types/index.ts', typeName: 'IngestResult' },
  { tool: 'rew_compare_measurements', file: 'src/tools/compare.ts', typeName: 'CompareResult' },
  { tool: 'rew_analyze_room_modes', file: 'src/tools/room-modes.ts', typeName: 'RoomModesResult' },
  { tool: 'rew_analyze_decay', file: 'src/tools/decay.ts', typeName: 'DecayResult' },
  { tool: 'rew_analyze_impulse', file: 'src/tools/impulse.ts', typeName: 'ImpulseResult' },
  { tool: 'rew_interpret_with_glm_context', file: 'src/tools/glm-interpret.ts', typeName: 'GLMInterpretResult' },
  { tool: 'rew_average_measurements', file: 'src/tools/averaging.ts', typeName: 'AveragingToolResult' },
  { tool: 'rew_analyze_room', file: 'src/tools/analyze-room.ts', typeName: 'AnalyzeRoomResult' },
  { tool: 'rew_compare_to_target', file: 'src/tools/target-compare.ts', typeName: 'TargetCompareToolResult' },
  { tool: 'rew_checkup', file: 'src/tools/checkup.ts', typeName: 'CheckupResult' },
  { tool: 'rew_optimize_room', file: 'src/tools/optimize-room.ts', typeName: 'OptimizeRoomResult' }
];

/** A JSON Schema node. */
export type JsonSchema = { [keyword: string]: unknown };

/** The generated file's path, repo-relative. */
export const GENERATED_SCHEMAS_FILE = 'src/tools/output-schemas.generated.ts';

/** The directory of the generated files it is assembled from, repo-relative. Holds nothing else. */
export const GENERATED_SCHEMAS_DIR = 'src/tools/output-schemas';

function compilerOptions(repoRoot: string): ts.CompilerOptions {
  const configPath = path.join(repoRoot, 'tsconfig.json');
  const read = ts.readConfigFile(configPath, (p) => ts.sys.readFile(p));
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
  return ts.parseJsonConfigFileContent(read.config, ts.sys, repoRoot).options;
}

/** Walks resolved TypeScript types into JSON Schema, collecting named types as `$defs`. */
class SchemaWriter {
  private readonly defs = new Map<string, JsonSchema>();
  private readonly defNames = new Map<ts.Type, string>();
  /** Where each of the `$defs` is declared, as the checker's absolute path. */
  readonly defFiles = new Map<string, string>();

  constructor(private readonly checker: ts.TypeChecker, private readonly where: string) {}

  root(type: ts.Type): JsonSchema {
    const body = this.expand(type, []);
    const schema: JsonSchema = { type: 'object', ...body };
    if (body.type !== undefined && body.type !== 'object') {
      throw new Error(`${this.where}: the result type is not an object`);
    }
    if (this.defs.size > 0) {
      schema.$defs = Object.fromEntries([...this.defs.entries()].sort(([a], [b]) => a.localeCompare(b)));
    }
    return schema;
  }

  private nameOf(type: ts.Type): string | undefined {
    if (type.aliasSymbol && !type.aliasTypeArguments?.length) return type.aliasSymbol.getName();
    const symbol = type.getSymbol();
    if (
      symbol &&
      symbol.flags & (ts.SymbolFlags.Interface | ts.SymbolFlags.Class) &&
      !(type as ts.TypeReference).typeArguments?.length
    ) {
      return symbol.getName();
    }
    return undefined;
  }

  private isPrimitiveLike(type: ts.Type): boolean {
    const members = type.isUnion() ? type.types : [type];
    return members.every((t) => (t.flags & (ts.TypeFlags.Literal | ts.TypeFlags.Null | ts.TypeFlags.Undefined |
      ts.TypeFlags.String | ts.TypeFlags.Number | ts.TypeFlags.Boolean | ts.TypeFlags.BooleanLiteral)) !== 0);
  }

  /** A schema for `type`, by `$ref` when the type is named and not a literal union. */
  private schema(type: ts.Type, trail: string[]): JsonSchema {
    const name = this.nameOf(type);
    if (!name || this.isPrimitiveLike(type)) return this.expand(type, trail);
    let defName = this.defNames.get(type);
    if (!defName) {
      defName = name;
      for (let i = 2; this.defs.has(defName); i++) defName = `${name}${i}`;
      this.defNames.set(type, defName);
      this.defs.set(defName, {});
      const declaration = (type.aliasSymbol ?? type.getSymbol())?.declarations?.[0];
      if (declaration) this.defFiles.set(defName, declaration.getSourceFile().fileName);
      this.defs.set(defName, this.expand(type, [...trail, name]));
    }
    return { $ref: `#/$defs/${defName}` };
  }

  private expand(type: ts.Type, trail: string[]): JsonSchema {
    const f = type.flags;
    const at = (): string => `${this.where}${trail.length ? ` at ${trail.join('.')}` : ''}`;
    if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return {};
    if (f & ts.TypeFlags.Boolean) return { type: 'boolean' };
    if (f & ts.TypeFlags.Null) return { type: 'null' };
    if (f & ts.TypeFlags.StringLiteral) return { const: (type as ts.StringLiteralType).value };
    if (f & ts.TypeFlags.NumberLiteral) return { const: (type as ts.NumberLiteralType).value };
    if (f & ts.TypeFlags.BooleanLiteral) return { const: this.checker.typeToString(type) === 'true' };
    if (f & ts.TypeFlags.String) return { type: 'string' };
    if (f & ts.TypeFlags.Number) return { type: 'number' };
    if (f & ts.TypeFlags.Undefined) throw new Error(`${at()}: a lone undefined has no JSON form`);

    if (type.isUnion()) return this.union(type.types, trail);

    if (this.checker.isArrayType(type)) {
      const [element] = this.checker.getTypeArguments(type as ts.TypeReference);
      return { type: 'array', items: this.schema(element, [...trail, '[]']) };
    }
    if (this.checker.isTupleType(type)) {
      const elements = this.checker.getTypeArguments(type as ts.TypeReference);
      const items = this.union(elements, [...trail, '[]']);
      return { type: 'array', items, minItems: elements.length, maxItems: elements.length };
    }
    if (f & ts.TypeFlags.Object || type.isIntersection()) return this.object(type, trail);
    throw new Error(`${at()}: unsupported type ${this.checker.typeToString(type)}`);
  }

  private union(members: readonly ts.Type[], trail: string[]): JsonSchema {
    const defined = members.filter((t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)));
    // `boolean` arrives as `true | false`
    const trueType = defined.find((t) => t.flags & ts.TypeFlags.BooleanLiteral && this.checker.typeToString(t) === 'true');
    const falseType = defined.find((t) => t.flags & ts.TypeFlags.BooleanLiteral && this.checker.typeToString(t) === 'false');
    const rest = trueType && falseType ? defined.filter((t) => t !== trueType && t !== falseType) : defined;
    const schemas = rest.map((t) => this.schema(t, trail));
    if (trueType && falseType) schemas.push({ type: 'boolean' });

    if (schemas.length === 1) return schemas[0];
    if (schemas.every((s) => 'const' in s && Object.keys(s).length === 1)) {
      return { enum: schemas.map((s) => s.const) };
    }
    return { anyOf: schemas };
  }

  private object(type: ts.Type, trail: string[]): JsonSchema {
    if (this.checker.getSignaturesOfType(type, ts.SignatureKind.Call).length > 0) {
      throw new Error(`${this.where} at ${trail.join('.')}: a function has no JSON form`);
    }
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const prop of this.checker.getPropertiesOfType(type)) {
      const name = prop.getName();
      const propType = this.checker.getTypeOfSymbol(prop);
      const members = propType.isUnion() ? propType.types : [propType];
      const canBeUndefined = members.some((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
      const onlyUndefined = members.every((t) => t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void));
      if (onlyUndefined) continue;
      const schema = { ...this.schema(propType, [...trail, name]) };
      const doc = ts.displayPartsToString(prop.getDocumentationComment(this.checker)).trim();
      if (doc) schema.description = doc.replace(/\s+/g, ' ');
      properties[name] = schema;
      if (!(prop.flags & ts.SymbolFlags.Optional) && !canBeUndefined) required.push(name);
    }
    const schema: JsonSchema = { type: 'object', properties };
    if (required.length > 0) schema.required = required;
    const index = this.checker.getIndexInfosOfType(type).find((info) => info.keyType.flags & ts.TypeFlags.String);
    if (index) schema.additionalProperties = this.schema(index.type, [...trail, '[key]']);
    return schema;
  }
}

interface GeneratedSchemas {
  schemas: Record<string, JsonSchema>;
  /** Per tool, the repo-relative file that declares each type in its `$defs`. */
  defFiles: Record<string, Map<string, string>>;
}

function generate(repoRoot: string): GeneratedSchemas {
  const files = [...new Set(OUTPUT_TYPE_SOURCES.map((s) => path.join(repoRoot, s.file)))];
  const program = ts.createProgram(files, compilerOptions(repoRoot));
  const checker = program.getTypeChecker();
  const schemas: Record<string, JsonSchema> = {};
  const defFiles: GeneratedSchemas['defFiles'] = {};
  for (const source of OUTPUT_TYPE_SOURCES) {
    const sourceFile = program.getSourceFile(path.join(repoRoot, source.file));
    if (!sourceFile) throw new Error(`Cannot read ${source.file}`);
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
    const exported = moduleSymbol && checker.getExportsOfModule(moduleSymbol).find((s) => s.getName() === source.typeName);
    if (!exported) throw new Error(`${source.file} does not export ${source.typeName}`);
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    const writer = new SchemaWriter(checker, `${source.tool} (${source.typeName})`);
    schemas[source.tool] = writer.root(checker.getDeclaredTypeOfSymbol(symbol));
    defFiles[source.tool] = new Map([...writer.defFiles].map(([name, file]) =>
      [name, path.relative(repoRoot, file).split(path.sep).join('/')]));
  }
  return { schemas, defFiles };
}

/** The output schema of every tool in {@link OUTPUT_TYPE_SOURCES}, generated from its result type. */
export function generateOutputSchemas(repoRoot: string): Record<string, JsonSchema> {
  return generate(repoRoot).schemas;
}

/** A `$defs` entry several tools have, written once. */
interface SharedDef {
  schema: JsonSchema;
  /** Repo-relative path of the module that declares the type. */
  owner: string;
}

const defsOf = (schema: JsonSchema): Record<string, JsonSchema> => (schema.$defs ?? {}) as Record<string, JsonSchema>;

/**
 * The definitions more than one tool has, by name. A name is shared only when
 * every tool that has it has the same schema, declared in the same file.
 */
function sharedDefs({ schemas, defFiles }: GeneratedSchemas): Map<string, SharedDef> {
  const copies = new Map<string, Array<{ text: string; def: SharedDef }>>();
  for (const [tool, schema] of Object.entries(schemas)) {
    for (const [name, def] of Object.entries(defsOf(schema))) {
      const owner = defFiles[tool].get(name) ?? '';
      copies.set(name, [...(copies.get(name) ?? []), { text: `${owner}\n${JSON.stringify(def)}`, def: { schema: def, owner } }]);
    }
  }
  const shared = new Map<string, SharedDef>();
  for (const [name, found] of copies) {
    const [first] = found;
    if (found.length > 1 && first.def.owner.startsWith('src/') && found.every((c) => c.text === first.text)) {
      shared.set(name, first.def);
    }
  }
  return shared;
}

/** The file a declaring module's shared definitions are kept in: `src/types/causes.ts` in `types-causes.generated`. */
function sharedBase(owner: string): string {
  return `${owner.replace(/^src\//, '').replace(/\.tsx?$/, '').replaceAll('/', '-')}.generated`;
}

function renderSharedModule(owner: string, defs: Array<[string, JsonSchema]>): string {
  const constants = defs.map(([name, schema]) =>
    `export const ${name}: { [keyword: string]: unknown } = ${JSON.stringify(schema, null, 2)};\n`);
  return `/**
 * Generated by src/test-support/output-schema-generator.ts from types in
 * ${owner} that several tools' output schemas use.
 * Do not edit; run \`npm run schemas\` after changing a type.
 */

${constants.join('\n')}`;
}

/** Where a tool's schema is kept: `rew_analyze_room` in `analyze-room.generated.ts`, as `REW_ANALYZE_ROOM`. */
function toolModule(tool: string): { base: string; constant: string } {
  return { base: `${tool.replace(/^rew_/, '').replaceAll('_', '-')}.generated`, constant: tool.toUpperCase() };
}

/** Stands for a shared definition while a tool's schema is turned into text. */
const SHARED_MARK = '\u0000shared:';

function renderToolModule(source: OutputTypeSource, schema: JsonSchema, shared: Map<string, SharedDef>): string {
  const used = Object.keys(defsOf(schema)).filter((name) => shared.has(name));
  // $defs keeps its order; a shared definition's value becomes the imported constant
  const body = schema.$defs === undefined ? schema : {
    ...schema,
    $defs: Object.fromEntries(Object.entries(defsOf(schema)).map(([name, def]) =>
      [name, shared.has(name) ? `${SHARED_MARK}${name}` : def]))
  };
  let text = JSON.stringify(body, null, 2);
  for (const name of used) text = text.replace(JSON.stringify(`${SHARED_MARK}${name}`), () => name);

  const byOwner = new Map<string, string[]>();
  for (const name of used) {
    const { owner } = shared.get(name) as SharedDef;
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), name]);
  }
  const imports = [...byOwner.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([owner, names]) =>
    `import { ${names.join(', ')} } from './shared/${sharedBase(owner)}.js';\n`).join('');
  return `/**
 * Generated by src/test-support/output-schema-generator.ts from
 * ${source.typeName} (${source.file}).
 * Do not edit; run \`npm run schemas\` after changing a type.
 */

${imports}${imports && '\n'}export const ${toolModule(source.tool).constant}: { type: 'object'; [keyword: string]: unknown } = ${text};
`;
}

/** The text of {@link GENERATED_SCHEMAS_FILE}, which gathers the tools' files, for `schemas`. */
export function renderOutputSchemasModule(schemas: Record<string, JsonSchema>): string {
  const tools = Object.keys(schemas);
  const owners = OUTPUT_TYPE_SOURCES.map((s) => ` *   ${s.tool}: ${s.typeName} (${s.file})`).join('\n');
  const imports = tools.map((tool) => {
    const { base, constant } = toolModule(tool);
    return `import { ${constant} } from './${path.posix.basename(GENERATED_SCHEMAS_DIR)}/${base}.js';`;
  }).join('\n');
  const entries = tools.map((tool) => `  ${tool}: ${toolModule(tool).constant}`).join(',\n');
  return `/**
 * Generated by src/test-support/output-schema-generator.ts from the result
 * types below. Do not edit; run \`npm run schemas\` after changing a type.
 *
${owners}
 */

${imports}

export const OUTPUT_SCHEMAS: Record<string, { type: 'object'; [keyword: string]: unknown }> = {
${entries}
};
`;
}

/** Every generated file (repo-relative path) and its text. */
export function renderOutputSchemaFiles(repoRoot: string): Map<string, string> {
  const generated = generate(repoRoot);
  const { schemas } = generated;
  const shared = sharedDefs(generated);
  const files = new Map([[GENERATED_SCHEMAS_FILE, renderOutputSchemasModule(schemas)]]);
  for (const source of OUTPUT_TYPE_SOURCES) {
    files.set(
      `${GENERATED_SCHEMAS_DIR}/${toolModule(source.tool).base}.ts`,
      renderToolModule(source, schemas[source.tool], shared)
    );
  }
  const byOwner = new Map<string, Array<[string, JsonSchema]>>();
  for (const [name, { schema, owner }] of [...shared].sort(([a], [b]) => a.localeCompare(b))) {
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), [name, schema]]);
  }
  for (const [owner, defs] of byOwner) {
    files.set(`${GENERATED_SCHEMAS_DIR}/shared/${sharedBase(owner)}.ts`, renderSharedModule(owner, defs));
  }
  return files;
}
