import * as bunyan from "bunyan";
import * as Joi from "joi";
import type { Knex } from "knex";
import type KnexPostgis from "knex-postgis";

export interface IParamsToQueryString {
  field: string;
  operation: string;
  value?: string;
  schema?: any;
}

export interface IParamsSearchQueryParser {
  [index: string]: string;
}

export type IDefaultTypeCast = <T>(arg: T) => T;
export type ITypeCastGeneric = <T>(arg: string) => T;
export type ITypeCastString = (arg: string) => string;
export type ITypeCastNumber = (arg: string) => number;
export type ITypeCastBoolean = (arg: string) => boolean;

export interface IValidatorInspectorReport {
  [index: string]: {
    type: string;
    required: boolean;
    keyComponent: boolean;
    geoqueryType: null | string;
    jsonType: boolean;
    softDeleteFlag: boolean;
    updateDisabled: boolean;
    createRequired: boolean;
    createDisabled: boolean;
    typecast:
      ITypeCastString | ITypeCastNumber | ITypeCastBoolean | IDefaultTypeCast;
    validate: any;
  };
}

export interface IParamsGenerateSearchQueryError {
  error: string;
  field: string;
  type: string;
  operation: string;
}

export interface IFieldAndOperation {
  field: string;
  operation: string;
}

interface ISearchQueryComponent {
  field: string;
  rawValue: string;
  operation: string;
  type: string;
  value: string | number | boolean | string[] | number[];
}

interface ISearchQueryError {
  field: string;
  error: string;
}

export interface ISearchQueryContext {
  fields?: string[];
  separator?: string;
  /** @deprecated misspelled; accepted on input and normalized to `separator` */
  seperator?: string;
  notWhere?: string;
  statementContext?: string;
  orderBy?: {
    column: string;
    order: string;
  }[];
  distinct?: boolean;
  page?: number;
  limit?: number;
}

export interface IQueryContextResponse {
  errors: ISearchQueryError[];
  context: ISearchQueryContext;
}

export interface ISearchQueryResponse {
  errors: ISearchQueryError[];
  components: ISearchQueryComponent[];
}

export interface IParamsGenerateOperations {
  db: Knex;
  st: KnexPostgis.KnexPostgis;
  validator: Joi.Schema;
  resource: string;
}

export interface IParamsQueryCore {
  db: Knex;
  st: KnexPostgis.KnexPostgis;
  resource: string;
  context: ISearchQueryContext;
  schemaResource: ISchemaResource;
  supportsReturn: boolean;
}

export interface IParamsToQueryBase extends IParamsQueryCore {
  query: any | any[];
}
export interface IParamsToQueryWithSearch extends IParamsToQueryBase {
  searchQuery: any;
}

export interface IParamsToDeleteQueryWithSearch extends IParamsToQueryWithSearch {
  hardDelete?: boolean;
}

export interface IParamsToSearchQuery extends IParamsQueryCore {
  components: ISearchQueryComponent[];
  subqueryOptions?: ISubqueryOptions;
  geoFields?: IObjectGeoFields;
  /** primary key columns; the default order where a dialect needs one */
  keyFields?: string[];
}

export interface IParamsProcessBase {
  payload: any;
  context?: any;
  requestId: string;
  apiType: string;
  /**
   * the caller asked for the SQL (REST `x-get-sql` or `/debug/`, GraphQL
   * `sql`): render it once as `result.sqlString` and include it in the
   * response log. Rendering costs CPU, so it is skipped otherwise.
   */
  includeSql?: boolean;
}

export interface IParamsProcessWithSearch extends IParamsProcessBase {
  searchQuery?: any;
}

export interface IParamsProcessDelete extends IParamsProcessWithSearch {
  hardDelete?: boolean;
}

export interface IServiceResource {
  [index: string]: Joi.Schema;
}

export interface IServiceConfig {
  db: Knex;
  st: KnexPostgis.KnexPostgis;
  resources: IServiceResource;
}

export interface IResourceQueryBase {
  db: Knex;
  st: KnexPostgis.KnexPostgis;
  resource: string;
}

export interface IParamsControllerSpecs {
  unique: boolean;
}

export interface IServiceOperationsResult {
  sql: Knex.QueryBuilder;
}

export type ICreateOperation = ({
  payload,
}: IParamsProcessBase) => Promise<IServiceOperationsResult>;
export type IReadOperation = ({
  payload,
}: IParamsProcessBase) => Promise<IServiceOperationsResult>;
export type IUpdateOperation = ({
  payload,
  searchQuery,
}: IParamsProcessWithSearch) => Promise<IServiceOperationsResult>;
export type IDelOperation = ({
  payload,
  searchQuery,
  hardDelete,
}: IParamsProcessDelete) => Promise<IServiceOperationsResult>;
export type ISearchOperation = (
  payload: any
) => Promise<IServiceOperationsResult>;

export type IOperation =
  | ICreateOperation
  | IReadOperation
  | IUpdateOperation
  | IDelOperation
  | ISearchOperation;

export interface IServiceOperations {
  create: ICreateOperation;
  read: IReadOperation;
  update: IUpdateOperation;
  del: IDelOperation;
  search: ISearchOperation;
}

export interface IValidationExpanderSchema {
  create: Joi.Schema;
  read: Joi.Schema;
  update: Joi.Schema;
  delete: Joi.Schema;
  search: Joi.Schema;
}
export interface IValidationExpanderReport {
  create: IValidatorInspectorReport;
  read: IValidatorInspectorReport;
  update: IValidatorInspectorReport;
  delete: IValidatorInspectorReport;
  search: IValidatorInspectorReport;
}
export interface IValidationExpanderMeta {
  softDeleteFields: any[];
  uniqueKeyComponents: any[];
  searchQueryParser: (
    query: any,
    apiType: string,
    context?: any
  ) => Promise<ISearchQueryResponse>;
}

export interface TResponseGenerics {
  create: TResponseGenericCreate;
  read: TResponseGenericRead;
  update: TResponseGenericUpdate;
  delete: TResponseGenericDelete;
}

export interface IValidationExpander {
  schema: IValidationExpanderSchema;
  report: IValidationExpanderReport;
  meta: IValidationExpanderMeta;
}

export type IObjectTransformer = (obj: object) => object;

export interface IObjectTransformerMap {
  [index: string]: IObjectTransformer;
}

export interface IClassResourceMap {
  [index: string]: IClassResource;
}

export interface IClassResourceConstructor {
  db: Knex;
  st: KnexPostgis.KnexPostgis;
  logger: bunyan;
  name: string;
  validator: Joi.Schema;
  schemaResource: ISchemaResource;
  middlewareFn?: IObjectTransformer;
  subResourceName?: string;
  aggregationFn?: TKnexSubQuery;
  geoFields?: IObjectGeoFields;
  supportsReturn: boolean;
  pageLimit: number;
  redactedFields?: string[];
}

export type TAsyncResourceResponse = Promise<
  IRejectResource | IResolveResource
>;

export interface IClassResource {
  db: Knex;
  st: KnexPostgis.KnexPostgis;
  logger: bunyan;
  name: string;
  validator: Joi.Schema;
  schemaResource: ISchemaResource;
  middlewareFn?: IObjectTransformer;
  schema: IValidationExpanderSchema;
  report: IValidationExpanderReport;
  meta: IValidationExpanderMeta;
  generics: TResponseGenerics;
  hasSubquery: boolean;
  subResourceName?: string;
  aggregationFn?: TKnexSubQuery;
  geoFields?: IObjectGeoFields;
  supportsReturn: boolean;
  pageLimit: number;

  queryBase(): IResourceQueryBase;
  contextParser(input: IParamsProcessBase): IResourceContextParserResponse;

  create(payload: IParamsProcessBase): TAsyncResourceResponse;
  read(payload: IParamsProcessBase): TAsyncResourceResponse;
  update(payload: IParamsProcessWithSearch): TAsyncResourceResponse;
  delete(payload: IParamsProcessDelete): TAsyncResourceResponse;
  search(
    payload: IParamsProcessBase,
    subqueryOptions?: ISubqueryOptions
  ): TAsyncResourceResponse;

  transformRecords(records: any[]): any[];
}

export interface ISubqueryOptions {
  subqueryContext?: boolean;
  subquery?: Knex.QueryBuilder;
  aggregationFn?: TKnexSubQuery;
}

export type TKnexSubQuery = (query: Knex.QueryBuilder) => Knex.QueryBuilder;

export interface IComplexResourceConfig {
  topResourceName: string;
  subResourceName: string;
  calculatedFields: IObjectStringByString;
  groupBy?: string[];
}

export interface IRejectResource {
  errorType: string;
  error: Error;
  result?: undefined;
}

export interface IResolveResource {
  errorType?: undefined;
  error?: undefined;
  result: {
    sql: Knex.QueryBuilder;
    context: ISearchQueryContext;
    query: any;
    /** the SQL as text; present only when the caller asked for it */
    sqlString?: string;
  };
}

export interface IResourceContextParserResponse extends IRejectResource {
  context: ISearchQueryContext;
}

export type TResponseGenericCreate = (
  input: IParamsProcessBase
) => TAsyncResourceResponse;

export type TResponseGenericRead = (
  input: IParamsProcessBase
) => TAsyncResourceResponse;

export type TResponseGenericUpdate = (
  input: IParamsProcessWithSearch
) => TAsyncResourceResponse;

export type TResponseGenericDelete = (
  input: IParamsProcessDelete
) => TAsyncResourceResponse;

export interface IDatabaseBootstrap {
  db: Knex;
}

export interface IDatabaseBootstrapRaw extends IDatabaseBootstrap {
  dbResourceRawRows: any;
  joiBase: any;
}

export type TDatabaseResources = [string, Joi.Schema];

export interface IServiceResolverResponseBase {
  data: any | any[] | null;
  count?: number;
}
export interface IServiceResolverResponse extends IServiceResolverResponseBase {
  sql: string;
  debug: {
    now: number;
    reqId: string;
    input: {
      payload: any;
      context: any;
      options: any;
    };
    serviceResponse: any;
  };
}

export interface ISchemaResource {
  resource_schema: string;
  resource_name: string;
}

export interface IObjectStringByString {
  [index: string]: string;
}
export interface IObjectStringByNumber {
  [index: string]: number;
}

export interface IObjectStringByGeneric<T> {
  [index: string]: T;
}

export interface IObjectGeoFields {
  [index: string]: {
    srid: number;
    type: string;
  };
}

export interface IServicePermission {
  _permission: number;
  create(): IServicePermission;
  read(): IServicePermission;
  update(): IServicePermission;
  delete(): IServicePermission;
  crud(): IServicePermission;
  none(): IServicePermission;
  get(): number;
}

export interface IConfigServicePermission {
  systemPermissions: number;
  resourcePermissions: IObjectStringByNumber;
}

export interface IReadinessOptions {
  /** no database answer within this many ms: not ready (default 2000) */
  timeoutMs?: number;
  /** a database answer slower than this many ms: degraded (default 500) */
  warnAfterMs?: number;
  /** probes within this many ms share one database check (default 1000) */
  cacheMs?: number;
}

export type TReadinessStatus = "ready" | "degraded" | "not_ready";

export interface IReadinessReport {
  status: TReadinessStatus;
  hostname: string;
  serviceVersion: string;
  timestamp: number;
  uptimeMs: number;
  checks: {
    database: {
      status: "up" | "slow" | "down" | "unknown";
      latencyMs: number;
      dialect: string;
      warnAfterMs?: number;
      error?: { code: string; message: string; driverCode?: string };
    };
    pool?: {
      status: "up" | "saturated";
      used: number;
      free: number;
      pending: number;
      max: number;
    };
    grpc?: { status: "up" | "down"; port: number | string };
  };
}

export interface IGrpcState {
  port: number | string;
  serving: boolean;
}
