/**
 * Writes docs/openapi.json and regenerates the Postman collection and
 * environments from it. Run with `npm run docs:export` (it builds first,
 * because Nest's dependency injection needs the compiled decorator metadata).
 *
 * The app is created but never listens, and the database is never contacted.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../app.module.js';
import { buildOpenApiDocument, setupApp } from '../setup-app.js';

const require = createRequire(import.meta.url);
const Converter = require('openapi-to-postmanv2') as {
  convert: (
    input: { type: 'json'; data: unknown },
    options: Record<string, unknown>,
    cb: (err: Error | null, result: ConversionResult) => void,
  ) => void;
};

interface ConversionResult {
  result: boolean;
  reason?: string;
  output: { type: string; data: PostmanCollection }[];
}

interface PostmanItem {
  name: string;
  item?: PostmanItem[];
  request?: {
    method?: string;
    url?: {
      raw?: string;
      path?: string[];
      variable?: { key: string; value: string }[];
      query?: { key: string; value: string; disabled?: boolean }[];
    };
    body?: { raw?: string };
    header?: { key: string; value: string; description?: string }[];
    auth?: { type: string; [key: string]: unknown };
  };
  event?: { listen: string; script: { type: string; exec: string[] } }[];
}

interface PostmanCollection {
  info: Record<string, unknown>;
  item: PostmanItem[];
  variable?: { key: string; value: string; type?: string }[];
  auth?: unknown;
}

/** Public URL of the Cloud Run service; used for the production environment file. */
const PRODUCTION_BASE_URL =
  process.env.PRODUCTION_BASE_URL ??
  'https://paysplit-api-598920525559.europe-west1.run.app';
const LOCAL_BASE_URL = 'http://localhost:8080';
/** Base64 of a small JPEG used as the sandbox selfie in Postman. */
const SANDBOX_SELFIE = join('docs', 'postman', 'sandbox-selfie.jpg.b64');

const ROOT = process.cwd();
const DOCS_DIR = join(ROOT, 'docs');
const POSTMAN_DIR = join(DOCS_DIR, 'postman');

/**
 * Saves tokens from sign-in / refresh responses. Written to the collection
 * and, when one is selected, to the environment too: an environment variable
 * takes precedence in Postman, so an empty one would hide the saved token.
 */
const SAVE_TOKENS_SCRIPT = [
  'const body = pm.response.json();',
  'if (body && body.success && body.data) {',
  '  for (const key of ["accessToken", "refreshToken"]) {',
  '    if (!body.data[key]) continue;',
  '    pm.collectionVariables.set(key, body.data[key]);',
  '    if (pm.environment.name) pm.environment.set(key, body.data[key]);',
  '  }',
  '}',
];

/** Saves the id of a created resource into a collection variable. */
const saveIdScript = (variable: string) => [
  'const body = pm.response.json();',
  `if (body && body.success && body.data && body.data.id) pm.collectionVariables.set("${variable}", body.data.id);`,
];

/** Collection variable that holds the id for each resource path. */
const ID_VARIABLES: [RegExp, string][] = [
  [/wallets(\/:id)?$/, 'walletId'],
  [/beneficiaries(\/:id)?$/, 'beneficiaryId'],
  [/split-rules(\/:id(\/(activate|pause|resume))?)?$/, 'ruleId'],
  [/split\/(run|executions(\/:id)?)$/, 'executionId'],
  [/admin\/payins(\/:id)?$/, 'payinId'],
];

/** List requests that save their first row's id for the detail requests after them. */
const LIST_SAVES: [RegExp, string][] = [
  [/api\/v1\/admin\/users$/, 'customerId'],
  [/api\/v1\/admin\/salary-transactions$/, 'salaryPaymentId'],
  [/api\/v1\/notifications$/, 'notificationId'],
  // Picks up a wallet or beneficiary made in an earlier session.
  [/api\/v1\/wallets$/, 'walletId'],
  [/api\/v1\/beneficiaries$/, 'beneficiaryId'],
  [/api\/v1\/me\/sessions$/, 'sessionId'],
];
/** Detail requests whose `:id` is one of the saved ids. */
const DETAIL_IDS: [RegExp, string][] = [
  [/admin\/users\/:id$/, 'customerId'],
  [/admin\/salary-transactions\/:id$/, 'salaryPaymentId'],
  [/admin\/executions\/:id$/, 'executionId'],
  [/notifications\/:id\/read$/, 'notificationId'],
  [/me\/sessions\/:id$/, 'sessionId'],
];

function visit(items: PostmanItem[], fn: (item: PostmanItem) => void): void {
  for (const item of items) {
    fn(item);
    if (item.item) visit(item.item, fn);
  }
}

function postProcess(collection: PostmanCollection): PostmanCollection {
  collection.info.name = 'PaySplit API';
  collection.info.description =
    'Generated from docs/openapi.json. Set `baseUrl` (or pick an environment), ' +
    'sign in, and `accessToken` / `refreshToken` are saved automatically.';
  collection.variable = [
    { key: 'baseUrl', value: LOCAL_BASE_URL, type: 'string' },
    { key: 'accessToken', value: '', type: 'string' },
    { key: 'refreshToken', value: '', type: 'string' },
    ...[
      ...new Set([
        ...ID_VARIABLES.map(([, key]) => key),
        'transactionReference',
        ...LIST_SAVES.map(([, key]) => key),
      ]),
    ].map((key) => ({ key, value: '', type: 'string' })),
  ];
  collection.auth = {
    type: 'bearer',
    bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }],
  };

  visit(collection.item, (item) => {
    const path = item.request?.url?.path?.join('/') ?? '';
    // The converter gives every protected request its own bearer token
    // ({{bearerToken}}, never set). Drop it so the request inherits the
    // collection's {{accessToken}}; public requests send no token at all.
    if (item.request) {
      if (item.request.auth?.type === 'bearer') delete item.request.auth;
      else if (!item.request.auth) item.request.auth = { type: 'noauth' };
    }
    // Also matches admin/auth/signin. verify-email starts a session too, and a
    // password change returns new tokens for this device.
    if (/(auth\/(signin|refresh|verify-email)|me\/password)$/.test(path)) {
      item.event = [
        ...(item.event ?? []).filter((e) => e.listen !== 'test'),
        {
          listen: 'test',
          script: { type: 'text/javascript', exec: SAVE_TOKENS_SCRIPT },
        },
      ];
    }
    // Created ids are saved and reused, so the flow runs without copying ids.
    const idVariable = ID_VARIABLES.find(([re]) => re.test(path))?.[1];
    if (idVariable && item.request) {
      for (const v of item.request.url?.variable ?? []) {
        if (v.key === 'id') v.value = `{{${idVariable}}}`;
      }
      if (
        item.request.method === 'POST' &&
        !path.endsWith(':id') &&
        !/\/(activate|pause|resume)$/.test(path)
      ) {
        item.event = [
          ...(item.event ?? []).filter((e) => e.listen !== 'test'),
          {
            listen: 'test',
            script: { type: 'text/javascript', exec: saveIdScript(idVariable) },
          },
        ];
      }
    }
    // Optional filters start switched off (an example filter would hide
    // results); page and limit stay, and a statement needs its dates.
    for (const q of item.request?.url?.query ?? []) {
      const required =
        ['page', 'limit'].includes(q.key) ||
        (path.endsWith('statements') && ['from', 'to'].includes(q.key));
      q.disabled = !required;
      if (q.key === 'walletId' || q.key === 'beneficiaryId')
        q.value = `{{${q.key}}}`;
    }
    // The history list saves the newest reference for detail and receipt.
    if (path.endsWith('api/v1/transactions') && item.request) {
      item.event = [
        ...(item.event ?? []).filter((e) => e.listen !== 'test'),
        {
          listen: 'test',
          script: {
            type: 'text/javascript',
            exec: [
              'const body = pm.response.json();',
              'if (body && body.success && body.data && body.data[0]) pm.collectionVariables.set("transactionReference", body.data[0].reference);',
            ],
          },
        },
      ];
    }
    for (const v of item.request?.url?.variable ?? []) {
      if (v.key === 'reference') v.value = '{{transactionReference}}';
    }
    // Admin: lists save the first customer / salary payment for the detail
    // requests; pay-in requests use the saved customer.
    const listVariable = LIST_SAVES.find(([re]) => re.test(path))?.[1];
    if (listVariable && item.request?.method === 'GET') {
      // For devices, prefer another device so "Sign a device out" does not
      // end the Postman session itself.
      const pick =
        listVariable === 'sessionId'
          ? 'body.data.find((s) => !s.current) || body.data[0]'
          : 'body.data[0]';
      item.event = [
        ...(item.event ?? []).filter((e) => e.listen !== 'test'),
        {
          listen: 'test',
          script: {
            type: 'text/javascript',
            exec: [
              'const body = pm.response.json();',
              `if (body && body.success && body.data && body.data[0]) pm.collectionVariables.set("${listVariable}", (${pick}).id);`,
            ],
          },
        },
      ];
    }
    const detailVariable = DETAIL_IDS.find(([re]) => re.test(path))?.[1];
    for (const v of item.request?.url?.variable ?? []) {
      if (detailVariable && v.key === 'id') v.value = `{{${detailVariable}}}`;
    }
    if (path.endsWith('admin/payins/preview')) {
      for (const q of item.request?.url?.query ?? []) {
        if (q.key === 'userId') {
          q.value = '{{customerId}}';
          q.disabled = false;
        }
      }
    }
    const body = item.request?.body;
    // Rule examples list both allocation fields; send a valid FIXED rule for
    // the beneficiary created just before, and a small confirmed edit.
    if (
      path.endsWith('split-rules') &&
      item.request?.method === 'POST' &&
      body
    ) {
      // Postman removes the comments before sending.
      body.raw = [
        '// Rule 1: the beneficiary saved by "Add a beneficiary". Send this first.',
        '// For rule 2, comment out this block and uncomment the wallet rule below, then send again.',
        '// Remove "activate" and "confirm" to create a DRAFT instead (activate it later).',
        '{',
        '  "name": "Mum monthly",',
        '  "destinationType": "BENEFICIARY",',
        '  "destinationId": "{{beneficiaryId}}",',
        '  "method": "FIXED",',
        '  "fixedAmount": 10000000,',
        '  "priority": 1,',
        '  "activate": true,',
        '  "confirm": true',
        '}',
        '',
        '// Rule 2: the wallet saved by "Create a wallet" (20% of the salary).',
        '// {',
        '//   "name": "Savings 20%",',
        '//   "destinationType": "WALLET",',
        '//   "destinationId": "{{walletId}}",',
        '//   "method": "PERCENTAGE",',
        '//   "percentageBps": 2000,',
        '//   "priority": 2,',
        '//   "activate": true,',
        '//   "confirm": true',
        '// }',
      ].join('\n');
    }
    if (
      path.endsWith('split-rules/:id') &&
      item.request?.method === 'PATCH' &&
      body
    ) {
      body.raw = JSON.stringify({ priority: 2, confirm: true }, null, 2);
    }
    // The selfie request carries a small real JPEG (random noise, not a face)
    // so it can be sent as is. The Dojah sandbox ignores image content; in
    // production a real selfie is required.
    if (path.endsWith('kyc/liveness') && body) {
      body.raw = JSON.stringify(
        { selfieImage: readFileSync(SANDBOX_SELFIE, 'utf8').trim() },
        null,
        2,
      );
    }
    // Money POSTs get a fresh Idempotency-Key per send (Postman's {{$guid}});
    // to see a replay, copy the key and send it again.
    for (const h of item.request?.header ?? []) {
      if (h.key.toLowerCase() === 'idempotency-key') h.value = '{{$guid}}';
    }
    if (
      path.endsWith('admin/payins') &&
      item.request?.method === 'POST' &&
      body
    ) {
      body.raw = JSON.stringify(
        { userId: '{{customerId}}', amount: 30000000 },
        null,
        2,
      );
    }
    if (path.endsWith('split/preview') && body) {
      body.raw = JSON.stringify({ basis: 'UNALLOCATED' }, null, 2);
    }
    // Refresh and logout send the saved refresh token.
    if (/auth\/(refresh|logout)$/.test(path) && body) {
      body.raw = JSON.stringify({ refreshToken: '{{refreshToken}}' }, null, 2);
    }
  });
  return collection;
}

function environment(name: string, baseUrl: string) {
  return {
    name: `PaySplit ${name}`,
    values: [
      { key: 'baseUrl', value: baseUrl, type: 'default', enabled: true },
      { key: 'accessToken', value: '', type: 'secret', enabled: true },
      { key: 'refreshToken', value: '', type: 'secret', enabled: true },
    ],
    _postman_variable_scope: 'environment',
  };
}

function convert(spec: unknown): Promise<PostmanCollection> {
  return new Promise((resolve, reject) => {
    Converter.convert(
      { type: 'json', data: spec },
      {
        folderStrategy: 'Tags',
        requestParametersResolution: 'Example',
        exampleParametersResolution: 'Example',
        includeAuthInfoInExample: false,
      },
      (err, result) => {
        if (err) return reject(err);
        if (!result.result) return reject(new Error(result.reason));
        resolve(result.output[0].data);
      },
    );
  });
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  console.log(`wrote ${path.replace(`${ROOT}/`, '')}`);
}

async function main(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn'],
  });
  setupApp(app);
  const document = buildOpenApiDocument(app);
  // Postman resolves {{baseUrl}}; the spec keeps real servers for Swagger UI.
  document.servers = [
    { url: PRODUCTION_BASE_URL, description: 'Production (Cloud Run)' },
    { url: LOCAL_BASE_URL, description: 'Local' },
  ];
  await app.close();

  mkdirSync(POSTMAN_DIR, { recursive: true });
  writeJson(join(DOCS_DIR, 'openapi.json'), document);

  const forPostman = { ...document, servers: [{ url: '{{baseUrl}}' }] };
  const collection = postProcess(await convert(forPostman));
  if (JSON.stringify(collection).includes('{{bearerToken}}'))
    throw new Error('A Postman request still has its own {{bearerToken}} auth');
  writeJson(join(POSTMAN_DIR, 'PaySplit.postman_collection.json'), collection);
  writeJson(
    join(POSTMAN_DIR, 'PaySplit.local.postman_environment.json'),
    environment('Local', LOCAL_BASE_URL),
  );
  writeJson(
    join(POSTMAN_DIR, 'PaySplit.production.postman_environment.json'),
    environment('Production', PRODUCTION_BASE_URL),
  );
}

await main();
