# Migrating from `nestjs-zod`

> **Prefer driving this migration with Claude / Cursor?** `npx skills add rodrigowbazevedo/zod-nest --skill zod-nest-migrate` installs an AI-agent skill that walks through the 8 steps below with per-step confirmation. See [`docs/skills.md`](docs/skills.md) for details.

This guide is for projects on the public [`nestjs-zod`](https://github.com/BenLorantfy/nestjs-zod) package migrating to `zod-nest`. The mechanical bits (uninstall, reinstall, swap imports) are quick; the behavioural changes (status resolution, I/O suffix, no `cleanupOpenApiDoc`) take a more careful read.

## Upgrading `zod-nest` 2.x → 3.0

Different audience from the rest of this guide: this section is for existing `zod-nest` users. Everything below it is for people coming from `nestjs-zod`.

**One breaking change — the Node floor moved from `>=22` to `>=22.12`.**

NestJS 12 ships as ESM. A CommonJS app doing `require('zod-nest')` transitively reaches `require('@nestjs/common')`, and unflagged `require(esm)` only landed in Node 22.12.0 — so the old `>=22` claim was false for anyone on Nest 12. Move to Node 22.12+ or 24. There are no code changes.

Everything else in 3.0 is additive:

- **NestJS 12 is supported.** Peers widen to `@nestjs/common` / `@nestjs/core` `>=11.0.1 <13.0.0` and `@nestjs/swagger` `>=11.0.0 <13.0.0`. Nest 11 keeps working — staying on it requires no change.
- **No API changes.** No renamed or removed exports, no changed signatures, no difference in the emitted document.

If you're on Nest 11 and Node 22.12+, this is a version bump and nothing else.

> Wondering whether to switch to NestJS 12's built-in Standard Schema support (`@Body({ schema })`, `StandardSchemaValidationPipe`)? See [`docs/why-this-exists.md`](docs/why-this-exists.md#nestjs-12s-native-standard-schema-support) — short version: pick one per document. Using the `schema` option on a `.meta({ id })` schema makes `applyZodNest` throw `AMBIGUOUS_RENAME`, because both sides emit the same component.

## Named query DTOs under OpenAPI 3.2

Also for existing `zod-nest` users, and **only if your document declares 3.2** — 3.1 documents are untouched.

A named query DTO (`@Query() params: SomeDto` or `@ZodQuery(schema)`) now collapses to a single `in: querystring` parameter instead of expanding to one parameter per field:

```yaml
# before                              # after
parameters:                           parameters:
  - { name: timeFrom, in: query, … }    - name: ActivityQuery
  - { name: timeTo,   in: query, … }      in: querystring
  - { name: search,   in: query, … }      required: true
                                          content:
                                            application/x-www-form-urlencoded:
                                              schema: { $ref: '#/components/schemas/ActivityQuery' }
```

**Nothing changes on the wire.** `?timeFrom=…&timeTo=…` is unaffected, and `ZodValidationPipe` behaves identically — this is a document-representation change. `in: querystring` is the field OpenAPI 3.2 added to say "the whole query string is this schema", which is what `queryParamStyle: 'ref'` had been approximating with `style: form` + `explode: true`.

What to do:

- **Happy with it** — nothing. This is the spec-correct representation.
- **Want the old expanded output** — pass `applyZodNest(raw, { queryParamStyle: 'expand' })`, or `@ZodQuery(schema, { ref: false })` for one handler. Both warn, and both go away in the next major.
- **Regenerating clients** — expect the query parameter to change shape. Client behaviour shouldn't, but the generated signature may.

Two 3.2 rules can make an operation keep expanding: only one `querystring` parameter is allowed per operation, and it can't sit beside an `in: query` parameter. A handler mixing a DTO with a plain `@Query('page')` therefore expands as before, with a warning naming the conflict. The document stays valid either way.

**`queryParamStyle` and `@ZodQuery`'s `ref` option are both deprecated** and will be removed in the next major, after which 3.1 always expands and 3.2 always collapses. They existed only because 3.1 could not express a whole-query-string schema.

## TL;DR — 5 bullets

1. **Bump Zod to v4** (`zod@^4`). `zod-nest` is v4-only.
2. **Replace `cleanupOpenApiDoc(SwaggerModule.createDocument(...))` with `applyZodNest(SwaggerModule.createDocument(...))`.** One call, mutates the doc, returns it.
3. **`@ZodResponse` keeps the same name and call shape** — only the import source changes. New superpowers: it stacks per status code, and it no longer applies `@HttpCode` internally.
4. **If you used `@ZodResponse({ status: X })` to also set the HTTP status, add an explicit `@HttpCode(X)`.** `nestjs-zod`'s `@ZodResponse` was a composite that called `@HttpCode` for you; `zod-nest`'s doesn't.
5. **DTO discriminator changed** — `Symbol.for('zod-nest.dto')` instead of `MyDto.isZodDto`. Check any reflection-based code.

## Prerequisites

- **Zod `>=4.4.0 <5.0.0`**. Migrate from v3 first if you haven't; [Zod's v3-to-v4 guide](https://zod.dev/v4) is the path.
- **NestJS `>=11.0.1 <13.0.0`** (both `@nestjs/common` and `@nestjs/core`). **`@nestjs/swagger` `>=11.0.0 <13.0.0`** — swagger 11 was the first release to accept nest 11 as a peer. NestJS 11 and 12 are both supported.
- **`rxjs` `>=7.6.0 <8.0.0`** (typically pulled in transitively by NestJS). The `>=7.6.0` floor matches the rxjs minor that added `types` to its `exports` map — earlier minors don't expose TypeScript declarations under `moduleResolution: 'Bundler'`, so compiling against `zod-nest`'s shipped `.d.ts` would fail.
- **`reflect-metadata` `>=0.2.0 <0.3.0`** — this is now a declared peer; install it explicitly if your existing setup only had it transitively from NestJS 10.
- **Node `>=22.12`**.
- **Drop `class-validator` / `class-transformer`** if you installed them only for `nestjs-zod` interop. If they're used elsewhere in your app (legacy DTOs, custom validators), leave them — `zod-nest` doesn't conflict, it just doesn't interoperate.

> Coming from NestJS 10? `zod-nest >=0.13.0` requires NestJS 11. NestJS 10 was dropped because it conflicts at install with the `reflect-metadata` 0.2.x line — the prior peer-dep declaration was wrong about supporting it.

## Install / uninstall

```bash
npm uninstall nestjs-zod
npm install zod-nest zod@^4
```

Peer dependencies (`@nestjs/common`, `@nestjs/core`, `@nestjs/swagger`, `rxjs`, `reflect-metadata`) are not bundled — they come from your app.

## Breaking changes (side-by-side)

| Concern                                              | `nestjs-zod`                                                                                    | `zod-nest`                                                                                                                                                  |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zod version                                          | v3 + v4                                                                                         | v4 only                                                                                                                                                     |
| Doc entry point                                      | `cleanupOpenApiDoc(SwaggerModule.createDocument(...))`                                          | `applyZodNest(rawDoc)` (mutates + returns)                                                                                                                  |
| Single-status response                               | `@ZodResponse({ type: Dto })` (composite of `@ZodSerializerDto` + `@ApiResponse` + `@HttpCode`) | `@ZodResponse({ type: Dto })` (composite of variant registration + `@ApiResponse`; **no internal `@HttpCode`** — caller controls status via `@HttpCode(n)`) |
| Older single-status pattern                          | `@ZodSerializerDto(Dto) + @ApiOkResponse({ type: Dto })`                                        | `@ZodResponse({ type: Dto })`                                                                                                                               |
| Multi-status responses                               | not stackable (`@ZodResponse` validates type-consistency at decoration time)                    | stack `@ZodResponse` calls; status inferred for the default variant                                                                                         |
| Internal `@HttpCode`                                 | `@ZodResponse({ status })` calls `@HttpCode(status)` internally                                 | not applied — caller controls actual status via `@HttpCode(n)`                                                                                              |
| I/O suffix                                           | always `_Output`                                                                                | only when input and output JSON Schemas actually differ                                                                                                     |
| DTO discriminator                                    | `MyDto.isZodDto === true`                                                                       | `Symbol.for('zod-nest.dto') in MyDto`                                                                                                                       |
| `io` representation                                  | symbol                                                                                          | string (`'input' \| 'output'`)                                                                                                                              |
| Codec mode                                           | `createZodDto(s, { codec: true })` flag                                                         | express in schema (`z.pipe`, `z.transform`); no flag                                                                                                        |
| Validation exception customization                   | input-side only                                                                                 | both pipe **and** interceptor; factory on each                                                                                                              |
| Serialization exception response body                | exposes the zod error tree                                                                      | opaque (`{ statusCode, message }`) — tree goes to logs only                                                                                                 |
| Validation-failure logging                           | none                                                                                            | `validationLogs: boolean \| { input?, output? }`                                                                                                            |
| Logger override                                      | none                                                                                            | `logger: LoggerService`                                                                                                                                     |
| Log redaction                                        | n/a                                                                                             | `redactKeys: readonly string[]` (replaces default list, no merge)                                                                                           |
| Log truncation                                       | n/a                                                                                             | `maxLoggedValueBytes: number` (default 4096)                                                                                                                |
| Doc-build errors                                     | silent / dangling refs at runtime                                                               | `ZodNestDocumentError` (`AMBIGUOUS_RENAME` / `DANGLING_REF` / `UNEXPANDABLE_PARAM_DTO`) — fails fast                                                        |
| `@Query()` / `@Param()` / `@Headers()` DTO expansion | exploded by `cleanupOpenApiDoc` based on `PREFIX` placeholder                                   | exploded by `applyZodNest`'s `expandParamMarkers` pass — symmetric output, one parameter per top-level field                                                |
| OpenAPI version on emitted doc                       | derived from `DocumentBuilder.setOpenAPIVersion(...)` (defaults to `'3.0.0'`)                   | forced to `'3.1.0'` by `applyZodNest` regardless of `DocumentBuilder` config                                                                                |
| Composition (experimental)                           | not a feature                                                                                   | `extend()` + `getLineage()` — `@experimental`                                                                                                               |
| Internal extension keys in spec                      | ~10 `x-nestjs_zod-*` keys remain                                                                | 0 (stripped at exit)                                                                                                                                        |
| `$ref` paths                                         | post-process rewrite                                                                            | emitted correctly by Zod's `uri` callback                                                                                                                   |
| `createZodGuard` / `validate()`                      | exported                                                                                        | dropped (use `schema.parse` / `schema.safeParse`)                                                                                                           |

## Step-by-step migration

### Step 1 — bump Zod

```diff
{
  "dependencies": {
-   "zod": "^3"
+   "zod": "^4"
  }
}
```

If your codebase still uses Zod v3 APIs, work through Zod's own [v3-to-v4 migration](https://zod.dev/v4) first. The big behavioural changes:

- `z.string().email()` → `z.email()` (similar for `url`, `uuid`, `cuid`, `iso.datetime()`, etc.)
- `z.string().refine(async ...)` requires `safeParseAsync` (the pipe falls back to it automatically).
- Metadata now lives on `.meta({ ... })` instead of `.describe(...)` / `.openapi(...)`.

### Step 2 — swap the package

```diff
{
  "dependencies": {
-   "nestjs-zod": "^x"
+   "zod-nest": "^0"
  }
}
```

### Step 3 — swap imports

```diff
- import {
-   createZodDto,
-   ZodValidationPipe,
-   ZodResponse,
-   cleanupOpenApiDoc,
- } from 'nestjs-zod';
+ import {
+   createZodDto,
+   ZodValidationPipe,
+   ZodResponse,
+   applyZodNest,
+ } from 'zod-nest';
```

`createZodDto`, `ZodValidationPipe`, and `ZodResponse` keep the same names — only the doc post-processor is renamed (`cleanupOpenApiDoc` → `applyZodNest`). If you're still on the older `@ZodSerializerDto + @ApiOkResponse` pattern (pre-`@ZodResponse`), see [Step 5](#step-5--rewrite-response-handlers) for the replacement.

### Step 4 — rewrite Swagger setup

```diff
  const raw = SwaggerModule.createDocument(app, config);
- const doc = cleanupOpenApiDoc(raw, { version: '3.1' });
+ const doc = applyZodNest(raw);
  SwaggerModule.setup('docs', app, doc);
```

`applyZodNest` emits the version you set with `DocumentBuilder.setOpenAPIVersion()` — any `3.1.x` or `3.2.x` passes through verbatim, and anything else falls back to `3.1.0` with a warning. 3.2 is a backward-compatible superset; it makes `QUERY` and WebDAV routes conformant, lets a streamed response say `itemSchema`, emits Response Object `summary`, and collapses a named query DTO to `in: querystring` (see [Query parameter style](docs/swagger-integration.md#query-parameter-style)). There's still no 3.0 path. It takes no required arguments — `applyZodNest(doc)` is the whole call. (zod-nest v1 required an `{ app }` argument; v2 removed it — output-side DTO usage is now read from the document's `responses`.)

If you served OpenAPI 3.0 from `nestjs-zod`, you'll need a downgrade pass _after_ `applyZodNest`. There are good standalone tools (e.g. `openapi-down-convert`) for this.

### Step 5 — rewrite response handlers

Most projects are already on `@ZodResponse`. The decorator keeps the same name and `{ status?, type, description? }` shape — only the import source changes:

```diff
  @Get(':id')
  @ZodResponse({ type: UserDto })
  getUser(): Promise<UserDto> { /* ... */ }
```

(No diff inside the body — that's the point. Just verify the `ZodResponse` import resolves to `zod-nest` after Step 3.)

If you're still on the older `@ZodSerializerDto + @ApiOkResponse` pair (pre-`@ZodResponse`), collapse them:

```diff
  @Get(':id')
- @ApiOkResponse({ type: UserDto })
- @ZodSerializerDto(UserDto)
+ @ZodResponse({ type: UserDto })
  getUser(): Promise<UserDto> { /* ... */ }
```

For multi-status, stack `@ZodResponse` — a capability nestjs-zod's `@ZodResponse` didn't have (it validated type consistency at decoration time, blocking duplicates):

```diff
  @Get(':id')
  @ZodResponse({ type: UserDto })                      // success — 200 inferred
- @ApiNotFoundResponse({ type: ErrorDto })
+ @ZodResponse({ status: 404, type: ErrorDto })
  getUser(): unknown { /* ... */ }
```

The success variant can omit `status` — the precedence chain (`@HttpCode` → method default) handles it. Set `status` explicitly only on off-happy-path variants.

**Non-default response statuses — add `@HttpCode(...)` to keep the same behaviour.** `nestjs-zod`'s `@ZodResponse` was a composite — it applied `@HttpCode(status)` for you under the hood. `zod-nest`'s `@ZodResponse({ status: X })` only declares the variant (for the OpenAPI doc and for picking the validation schema at runtime); it does **not** set the actual HTTP response status. If your handler relied on the implicit `@HttpCode`, add an explicit one:

```diff
  @Post('queue')
+ @HttpCode(HttpStatus.ACCEPTED)                                       // <- sets actual response status to 202
  @ZodResponse({ status: HttpStatus.ACCEPTED, type: QueuedJobDto })   // <- matches that status for validation + doc
  queue() { /* ... */ }
```

Without the `@HttpCode(...)`, NestJS returns the method default (`201` for POST, `200` for everything else) and the `@ZodResponse({ status: 202 })` variant never matches — your response goes out unvalidated. **Rule of thumb during migration: every `@ZodResponse({ status: X, ... })` whose `X` differs from the method default needs a matching `@HttpCode(X)` next to it.**

Statuses set by _thrown_ exceptions (e.g. `throw new NotFoundException()` → 404) don't need `@HttpCode` — Nest's exception filter sets the response status itself, and `@ZodResponse({ status: 404, ... })` matches against the resolved status at request time.

### Step 6 — register `ZodNestModule.forRoot()` (recommended)

`forRoot()` is optional but it's the easiest way to wire global pipe + interceptor + logging in one call:

```ts
@Module({
  imports: [
    ZodNestModule.forRoot({
      validationLogs: { output: true }, // log response-validation failures
      redactKeys: ['password', 'sessionId'], // replaces default list, no merge
    }),
  ],
})
class AppModule {}
```

If you prefer manual wiring (e.g. you already had `APP_PIPE` and `APP_INTERCEPTOR` providers from `nestjs-zod`), swap the class:

```diff
- { provide: APP_PIPE,        useClass: ZodValidationPipe },
- { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },
+ { provide: APP_PIPE,        useClass: ZodValidationPipe },          // same symbol
+ { provide: APP_INTERCEPTOR, useClass: ZodSerializerInterceptor },   // same symbol
```

The class names are identical to `nestjs-zod`'s. They just come from a different package now.

### Step 7 — fix reflections + `.Output` consumers

If your code reads `MyDto.isZodDto`:

```diff
- if (Dto.isZodDto) { /* ... */ }
+ if (Symbol.for('zod-nest.dto') in Dto) { /* ... */ }
+ // or use the exported predicate:
+ import { isZodDto } from 'zod-nest';
+ if (isZodDto(Dto)) { /* ... */ }
```

If your code references `MyDto.Output` (a separate output class that always existed in `nestjs-zod`):

```diff
- type Out = z.infer<typeof MyDto.Output.schema>;
+ // Output sibling exists only when input/output diverge;
+ // for non-divergent schemas, MyDto.Output === MyDto in effect.
+ type Out = z.output<typeof MyDto.schema>;        // canonical Zod-level type
```

The `Output` sibling class still exists for the cases where input/output diverge, but for type-level work on a single schema, prefer `z.output<typeof schema>` — it's stable regardless of suffix behaviour.

### Step 8 — verify the migration

Run your project's typecheck and test suite. zod-nest-specific gotchas to watch for:

- **Stale `nestjs-zod` imports** that the find-and-replace missed.
- **Tests asserting on the 500 response body** containing an `errors` field — that field is gone (see [Serialization exception body changes](#serialization-exception-body-changes)).
- **Reflections on `MyDto.isZodDto`** — replace with the new discriminator (see Step 7).
- **Code reading `MyDto.Output.schema`** as a separate sibling — `.Output` only exists when input/output diverge; prefer `z.output<typeof schema>` for type-level work.

## What stays the same

- `createZodDto(schema, options?)` signature is unchanged.
- `ZodValidationPipe` global registration as `APP_PIPE` still works.
- DTO classes are still classes (`instanceof` works for interceptors / guards).
- Zod-level composition (`pick`, `omit`, `partial`, `extend`) still composes schemas the same way.
- Async refinements work without extra wiring — the pipe uses `safeParseAsync`, or falls back to it under [`parseMode`](docs/module-options.md#parsemode) sync-first parsing.

## New features available after migration

- **Multi-status response stacking** — multiple `@ZodResponse` decorators per handler, validated per-status.
- **HTTP-method-aware default status** — POST → 201, others → 200, layered under `@HttpCode`.
- **Customizable serialization exception** — the output side now has a factory hook, not just the input side.
- **Validation logging** — opt-in, per-side, with redaction + truncation. See [`docs/logging.md`](docs/logging.md).
- **Doc-build error detection** — `ZodNestDocumentError` fails fast on `AMBIGUOUS_RENAME` and `DANGLING_REF` instead of letting invalid specs ship.
- **I/O suffix only when needed** — single `User` entry collapses input + output when their JSON Schemas are byte-equal; splits to `User` + `UserOutput` only on divergence.
- **Schema metadata for Swagger UI** — `title`, `description`, `examples`, `deprecated` on `.meta({ ... })` flow through to Swagger UI rendering.
- **Composition layer (experimental)** — `extend(Parent, builder)` + `getLineage(schema)` emit OpenAPI `allOf`. See [`docs/composition.md`](docs/composition.md).
- **Custom emission overrides** — `overrideJSONSchema(schema, fragment)` for per-instance registration, plus a `zod-nest/helpers` subpath shipping common JSON Schema fragments (`binaryFragment`, `uuidFragment`, …), typed sugar (`binary`, `opaque`), type-strict `enrich(...)`, and ready-to-drop presets (`FileSchema`, `BlobSchema`, `BufferSchema`). Per-call `Override` callback on `applyZodNest` for the per-emission escape hatch.
- **Multipart file uploads** — `zod-nest/express` and `zod-nest/fastify` subpaths with per-parser file schemas (`multerMemoryFile`, `multerDiskFile`, `fastifyMultipartFile`) and `@ZodMultipart` / `@ZodUploadedFile` / `@ZodUploadedFiles` / `@ZodMultipartBody`, replacing the hand-wired `@ApiConsumes` + `@ApiBody` + `ParseFilePipe` trio. See [`docs/file-uploads.md`](docs/file-uploads.md).

## Serialization exception body changes

The default response body of `ZodSerializationException` (HTTP 500) **no longer includes the `errors` field**. A serialization failure is a server-side contract violation; exposing the zod error tree to clients discloses internal schema structure.

```diff
  // Old (nestjs-zod) — leaked the error tree:
  {
    "statusCode": 500,
    "message": "Internal Server Error",
-   "errors": { /* z.treeifyError(zodError) */ }
  }

  // New (zod-nest) — opaque:
  {
    "statusCode": 500,
    "message": "Response validation failed"
  }
```

The full treeified error still goes through `ZodNestModule`'s validation log channel (with redaction and truncation), and `err.zodError` remains accessible on the exception instance for custom filters. The error is visible to operators, opaque to clients.

`ZodValidationException` (HTTP 400) is unchanged — client-side errors stay detailed.

If you had a client relying on the 500 body's `errors` field for diagnostics, switch to log-based observability or supply a custom `createSerializationException` factory. See [`docs/exceptions.md`](docs/exceptions.md#why-the-response-body-has-no-errors-field).

## Worked example

Before — a `nestjs-zod` handler. The 404 variant has to live as a separate `@ApiNotFoundResponse` because `nestjs-zod`'s `@ZodResponse` doesn't stack:

```ts
import { ApiNotFoundResponse } from '@nestjs/swagger';
import { cleanupOpenApiDoc, createZodDto, ZodResponse } from 'nestjs-zod';
import { z } from 'zod';

class UserDto extends createZodDto(z.object({ id: z.string().uuid(), name: z.string() })) {}
class ErrorDto extends createZodDto(z.object({ code: z.number(), message: z.string() })) {}

@Controller('users')
class UsersController {
  @Get(':id')
  @ZodResponse({ type: UserDto })
  @ApiNotFoundResponse({ type: ErrorDto }) // doc-only, not validated
  async getUser(@Param('id') id: string): Promise<UserDto> {
    /* ... */
  }
}

// main.ts
const raw = SwaggerModule.createDocument(app, config);
const doc = cleanupOpenApiDoc(raw, { version: '3.1' });
SwaggerModule.setup('docs', app, doc);
```

After — same handler with `zod-nest`. The 404 variant becomes a real validated `@ZodResponse`:

```ts
import { z } from 'zod';
import { applyZodNest, createZodDto, ZodResponse } from 'zod-nest';

const userSchema = z.object({ id: z.uuid(), name: z.string() }).meta({ id: 'User' });
const errorSchema = z.object({ code: z.number(), message: z.string() }).meta({ id: 'Error' });

class UserDto extends createZodDto(userSchema) {}
class ErrorDto extends createZodDto(errorSchema) {}

@Controller('users')
class UsersController {
  @Get(':id')
  @ZodResponse({ type: UserDto }) // 200 inferred
  @ZodResponse({ status: 404, type: ErrorDto }) // validated, not just declared
  async getUser(@Param('id') id: string): Promise<UserDto> {
    /* ... */
  }
}

// main.ts
const raw = SwaggerModule.createDocument(app, config);
const doc = applyZodNest(raw);
SwaggerModule.setup('docs', app, doc);
```

The visible diff is small — most lines stay. The behavioural diff is significant: the 404 variant now validates the exception body against `ErrorDto` instead of just declaring it for the doc; the OpenAPI doc emits as 3.1 without the `cleanupOpenApiDoc` ritual; and on top of all that, every input/output failure can be opted into structured logging through `ZodNestModule.forRoot({ validationLogs: true })`.

## FAQ / troubleshooting

**"I get `MyDto.isZodDto` undefined after the swap."**
The discriminator is now `Symbol.for('zod-nest.dto') in MyDto`, or use the exported `isZodDto(value)` predicate. Search for any `.isZodDto` access in your codebase.

**"My `_Output` suffix vanished from the OpenAPI doc."**
Intentional. The output entry is only emitted when input and output JSON Schemas actually differ. If your schema is byte-identical on both sides (no `transform`, no `default`, no `pipe`), the doc collapses to a single entry. To force the split, give input and output schemas distinct ids. See [`docs/recipes/shared-input-output-schema.md`](docs/recipes/shared-input-output-schema.md).

**"My 500 responses no longer include the `errors` field."**
Intentional (and a security improvement) — see [Serialization exception body changes](#serialization-exception-body-changes) above. Move client-side diagnostics to log-based observability or a custom factory.

**"After migration, my response shapes are gone from the OpenAPI doc — `responses.<status>` is empty even though `@ZodResponse({ type })` is on the handler."**
Fixed since `zod-nest@1.4.0`. `@ZodResponse` is now a composite decorator: it applies the equivalent `@ApiResponse(...)` automatically, so the doc carries the response shape without a manual `@ApiResponse` next to it. If you're on an earlier `zod-nest` version, either upgrade or pair every `@ZodResponse({ type })` with `@ApiResponse({ status, type })`. See [`docs/responses.md → "OpenAPI emission"`](docs/responses.md#openapi-emission). For binary downloads where you previously hand-wrote `@ApiOkResponse({ content: { 'application/octet-stream' } })`: use `@ZodResponse({ type: BlobDto, contentType: 'application/octet-stream' })` — the doc surfaces the real media type and validation is skipped. See [`docs/recipes/binary-downloads.md`](docs/recipes/binary-downloads.md).

**"I hand-wrote `@ApiOkResponse({ content: { 'text/event-stream' | 'application/x-ndjson': { schema } } })` for my SSE / NDJSON endpoints — can `@ZodResponse` do that now?"**
Yes. Pass `contentType` (e.g. `@ZodResponse({ type: EventDto, contentType: 'text/event-stream' })`), or just declare `@Header('Content-Type', 'text/event-stream')` and let it infer. The DTO describes one event / line; the media-type key matches, and validation is skipped automatically for stream content types (`stream` defaults to `true`). Override with `stream: false` to keep validating, and extend the recognised set globally via `ZodNestModuleOptions.streamContentTypes`. See [`docs/recipes/streaming-responses.md`](docs/recipes/streaming-responses.md).

**"`createZodDto(mySchema)` fails to compile with TS2509 — my response schema is a `z.discriminatedUnion` / `z.union` / `z.intersection`."**
A schema whose `z.infer<>` is a TS union can't be a class base, so `class Dto extends createZodDto(schema) {}` errors with _"Base constructor return type … is not an object type"_ (TS2509). For a **response**, you no longer need a DTO: pass the schema straight to `@ZodResponse({ type: mySchema })`. It's normalised to `createZodDto(schema).Output` internally — output IO, registered under the schema's `.meta({ id })` — replacing the old `registerSchema(schema)` + hand-written `@ApiResponse({ content: { … { schema: { $ref } } } })` workaround. Raw schemas also work in the array (`[schema]`) and tuple forms, and mix with DTOs. For a **request body**, put `@ZodBody(schema)` on the handler parameter — `create(@ZodBody(schema) body: z.infer<typeof schema>)` binds, validates (with the module's options) and documents it in one decorator. See [`docs/responses.md → "Passing a raw schema"`](docs/responses.md) and [`docs/recipes/intersection-with-union.md`](docs/recipes/intersection-with-union.md).

**"My multipart upload endpoint throws `ZodNestUnrepresentableError`, or its Swagger try-it-out form renders one stub field instead of a file picker."**
Two separate causes. The error means a `z.custom` / `z.instanceof` file field emitted `{}` — the shipped `FileSchema` / `BlobSchema` / `BufferSchema` presets only cover class-based runtime types, and neither multer nor `@fastify/multipart` produces a class. Use the platform helper (`multerMemoryFile()` from `zod-nest/express`, `fastifyMultipartFile()` from `zod-nest/fastify`) instead of hand-rolling a `z.custom`. The stub-field rendering is Swagger UI refusing to follow a `$ref` for a `multipart/form-data` body; `@ZodMultipart(shape)` emits the body inline for exactly this reason, and also sets `@ApiConsumes` for you.

Note that a multer file never reaches `@Body()` — `FileInterceptor` puts it on `req.file`, so a DTO listing the file alongside its text fields validates only in the document, not at runtime. `@ZodUploadedFile(name)` reads `req.file` and `@ZodMultipartBody()` reads the text fields, both against the one shape declared on `@ZodMultipart`. See [`docs/file-uploads.md`](docs/file-uploads.md) and [`docs/recipes/multipart-uploads.md`](docs/recipes/multipart-uploads.md).

**"I get `ZodNestDocumentError: DANGLING_REF` at boot."**
`applyZodNest` validates the final `$ref` graph. A dangling ref means a DTO is referenced from the doc but the registry doesn't know about it — typically a typo'd `.meta({ id })`, two `ZodNestRegistry` instances being used in the same app, or a user-supplied pre-pass that injected a ref to a non-existent component. Earlier versions also raised it when a named schema was nested through a clone — `Base.describe(...)`, `Base.refine(...)`, `z.compile(Base)`; those now resolve to the named ancestor. See [`docs/schema-identity.md`](docs/schema-identity.md). The error message lists every offending ref with a hint from the collected-usage table. Schemas used only as `extend()` parents auto-register since 1.6 (`extend()` calls `registerSchema` on parent + result); for other named-but-DTO-less references, register the schema directly with `registerSchema(schema)` or wrap it in `createZodDto`.

**"I get `ZodNestError: A schema referenced from inside its own emission has no id` after upgrading."**
A cycle reaches back to the root schema — mutual recursion, or a self-referencing getter — and that root has no `.meta({ id })`. The reference needs a `#/components/schemas/<id>` target, and an unnamed root has no component entry to point at. Earlier versions emitted anyway and produced a `$ref` that silently resolved to the **wrong** schema (the def that happened to contain the reference), so a doc that "worked" before was already describing the wrong shape. Give every schema in the cycle an id — `.meta({ id: 'Root' })` on the root is usually the only change needed. `strict: false` downgrades the throw, but leaves the reference unresolvable. See [`docs/exceptions.md`](docs/exceptions.md#unresolvable-self-reference-on-an-unnamed-root) and [`docs/recipes/recursive-schemas.md`](docs/recipes/recursive-schemas.md).

**"After migration, my `@Query()` DTOs emit a single bogus `x-zod-nest-dto` parameter instead of one parameter per field."**
You're seeing the unprocessed marker from `@nestjs/swagger`'s `_OPENAPI_METADATA_FACTORY` explosion. `applyZodNest` has to run on the doc to split it into per-field parameters — confirm Step 4 wired `applyZodNest(rawDoc)` between `SwaggerModule.createDocument(...)` and `SwaggerModule.setup(...)`. The expansion is symmetric with `nestjs-zod`'s `cleanupOpenApiDoc` (same field-per-parameter output) and covers `@Query()` / `@Param()` / `@Headers()` / `@Cookie()` uniformly. See [`docs/recipes/query-param-dtos.md`](docs/recipes/query-param-dtos.md).

**"I get `ZodNestDocumentError: UNEXPANDABLE_PARAM_DTO` at boot."**
A `@Query()` / `@Param()` / `@Headers()` / `@Cookie()` argument is bound to a `createZodDto` whose underlying schema isn't an object — typically `createZodDto(z.array(...))` or `createZodDto(z.union(...))`. The expansion has no top-level `properties` record to walk, so it bails out. Use `@Body()` for non-object DTOs, or restructure the schema as an object whose fields become the parameters. See [`docs/swagger-integration.md → UNEXPANDABLE_PARAM_DTO`](docs/swagger-integration.md#unexpandable_param_dto).

**"My emitted doc says `openapi: '3.0.0'` even though zod-nest claims 3.1-only output."**
Fixed in `applyZodNest` — it now writes `openapi: '3.1.0'` as its final step, regardless of `DocumentBuilder.setOpenAPIVersion(...)`. If you're still seeing `3.0.0`, double-check that the doc you're inspecting is the post-`applyZodNest` document (not the raw output from `SwaggerModule.createDocument`).

**"I get `ZodNestUnrepresentableError` for my `z.instanceof(File)` / `z.custom<T>()` field."**
JSON Schema can't represent `z.custom` / `z.instanceof` shapes — Zod emits `{}` and the engine throws in strict mode. For the common cases (`File` / `Blob` / `Buffer`) drop in the shipped presets:

```ts
import { FileSchema } from 'zod-nest/helpers';

class UploadDto extends createZodDto(z.object({ file: FileSchema })) {}
```

For everything else, register a JSON Schema fragment yourself using the `zod-nest/helpers` catalog so you don't have to hand-write the magic objects:

```ts
import { overrideJSONSchema } from 'zod-nest';
import { binary, uuidFragment } from 'zod-nest/helpers';

const PdfUpload = overrideJSONSchema(
  z.instanceof(File),
  binary({ contentMediaType: 'application/pdf' }),
);
const UserId = overrideJSONSchema(z.custom<string>(), uuidFragment);
```

For coercion shapes where the request and response sides need different fragments, pass `{ input, output }` instead of a raw fragment (additive overload, non-breaking). See [`docs/recipes/custom-openapi-overrides.md`](docs/recipes/custom-openapi-overrides.md) for the full helpers catalog and the I/O divergence pattern.

**"My async validation refinements don't fire."**
The pipe parses async (or falls back to `safeParseAsync` when sync-first), so async refinements work. Check that the schema is actually attached — `@Body() body: UserDto` (where `UserDto` is a `createZodDto` class) is the canonical wiring.

**"Cycle errors when emitting recursive schemas."**
Set `cycles: 'ref'` in the schema's `.meta(...)` (Zod v4 picks it up) and ensure the schema has an `id` (`.meta({ id: 'Comment' })`). See [`docs/recipes/recursive-schemas.md`](docs/recipes/recursive-schemas.md).

**"I get `ReferenceError: Cannot access 'X' before initialization` from a `z.lazy` getter when a module loads."**
Earlier versions resolved `z.lazy` getters while registering a schema, so two mutually recursive schemas in the same module crashed under native ESM — and silently lost dependent discovery under CommonJS, which is why the same code appeared to work under Jest. Dependent discovery now happens at document build. Upgrade; there's no code change on your side, and declaration order still doesn't matter. See [`docs/recipes/recursive-schemas.md`](docs/recipes/recursive-schemas.md#mutually-recursive-schemas).

**"What happened to `createZodGuard` / `validate()` helpers?"**
Dropped. Use `schema.parse(input)` / `schema.safeParse(input)` directly — they're Zod's own API and work the same way as the previous helpers.

**"Can I use `class-validator` decorators on a `zod-nest` DTO?"**
No. The DTO class returned by `createZodDto` is Zod-native. If you have legacy DTOs using `class-validator`, leave them as plain `@nestjs/swagger`-decorated classes; `zod-nest` doesn't touch them. Hybrid projects work as long as each DTO sticks to one library.

**"`npm install zod-nest` errors with `ERESOLVE … reflect-metadata`."**
Your app is on NestJS 10. `zod-nest >=0.13.0` declares `@nestjs/common >=11`; NestJS 10 pinned `reflect-metadata@^0.1.x`, which can't coexist with the `reflect-metadata >=0.2.0` peer this library now requires. Upgrade your NestJS to 11.x, or stay on `zod-nest@<0.13.0`.

For anything not covered here, file an issue at <https://github.com/rodrigowbazevedo/zod-nest/issues> with the smallest reproduction you can build.
