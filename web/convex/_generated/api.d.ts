/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as compatibility from "../compatibility.js";
import type * as compatibilityModel from "../compatibilityModel.js";
import type * as console from "../console.js";
import type * as cowatch from "../cowatch.js";
import type * as cowatchIce from "../cowatchIce.js";
import type * as cowatchKey from "../cowatchKey.js";
import type * as cowatchRules from "../cowatchRules.js";
import type * as credits from "../credits.js";
import type * as crons from "../crons.js";
import type * as debug from "../debug.js";
import type * as economy from "../economy.js";
import type * as entries from "../entries.js";
import type * as errors from "../errors.js";
import type * as estimator from "../estimator.js";
import type * as http from "../http.js";
import type * as identity from "../identity.js";
import type * as jobs from "../jobs.js";
import type * as library from "../library.js";
import type * as localFiles from "../localFiles.js";
import type * as metadata from "../metadata.js";
import type * as metadataBroker from "../metadataBroker.js";
import type * as metadataModel from "../metadataModel.js";
import type * as people from "../people.js";
import type * as push from "../push.js";
import type * as r2 from "../r2.js";
import type * as relays from "../relays.js";
import type * as reports from "../reports.js";
import type * as settings from "../settings.js";
import type * as signins from "../signins.js";
import type * as spend from "../spend.js";
import type * as stripe from "../stripe.js";
import type * as supports from "../supports.js";
import type * as upgrades from "../upgrades.js";
import type * as webpush from "../webpush.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  compatibility: typeof compatibility;
  compatibilityModel: typeof compatibilityModel;
  console: typeof console;
  cowatch: typeof cowatch;
  cowatchIce: typeof cowatchIce;
  cowatchKey: typeof cowatchKey;
  cowatchRules: typeof cowatchRules;
  credits: typeof credits;
  crons: typeof crons;
  debug: typeof debug;
  economy: typeof economy;
  entries: typeof entries;
  errors: typeof errors;
  estimator: typeof estimator;
  http: typeof http;
  identity: typeof identity;
  jobs: typeof jobs;
  library: typeof library;
  localFiles: typeof localFiles;
  metadata: typeof metadata;
  metadataBroker: typeof metadataBroker;
  metadataModel: typeof metadataModel;
  people: typeof people;
  push: typeof push;
  r2: typeof r2;
  relays: typeof relays;
  reports: typeof reports;
  settings: typeof settings;
  signins: typeof signins;
  spend: typeof spend;
  stripe: typeof stripe;
  supports: typeof supports;
  upgrades: typeof upgrades;
  webpush: typeof webpush;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  r2: import("@convex-dev/r2/_generated/component.js").ComponentApi<"r2">;
};
