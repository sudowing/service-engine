import gql from "graphql-tag";

import { COMPLEX_RESOLVER_SEPARATOR, NEW_LINE } from "../const";
import { IClassResource } from "../interfaces";
import {
  getFirstIfSeparated,
  transformNameforResolver,
  publicationPolicy,
  subqueryInputResources,
} from "../utils";

export const gqlTypes = ({
  dbResources,
  toSchemaScalar,
  Resources,
  supportsReturn,
  permissions,
}) => {
  const resources = Object.fromEntries(Resources);
  const schema = {
    query: [],
    mutation: [],
  };

  const policy = publicationPolicy(permissions, dbResources);
  const inputsOnly = subqueryInputResources(policy, Object.keys(dbResources));
  for (const name of Object.keys(dbResources)) {
    const permit = policy(name);
    // a resource is published only as far as its permissions allow
    if (!permit.any && !inputsOnly.has(name)) continue;
    const before = new Set(Object.keys(schema));

    const report = (resources[name] as IClassResource).report;
    const hasGeoQueryType =
      report.search &&
      !!Object.values(report.search).filter(
        ({ geoqueryType }) => !!geoqueryType
      ).length;

    const ResourceName = transformNameforResolver(name);

    schema[`type ${ResourceName}`] = [];
    schema[`input keys${ResourceName}`] = [];
    schema[`input in${ResourceName}`] = [];
    schema[`input in_arr_${ResourceName}`] = [];
    schema[`input in_range${ResourceName}`] = [];

    if (hasGeoQueryType) {
      schema[`input st_${ResourceName}`] = [];
    }

    schema[`input input${ResourceName}`] = [];

    for (const [field, record] of Object.entries(dbResources[name])) {
      const { notnull, type, primarykey }: any = record;
      const schemaScalar = toSchemaScalar(type);
      // the check for the search -> field is needed because of config `redactedFields`
      const geoType = !!(
        report.search[field] && report.search[field].geoqueryType
      );

      schema[`input in${ResourceName}`].push(`${field}: ${schemaScalar}`);
      schema[`input in_arr_${ResourceName}`].push(
        `${field}: [${schemaScalar}]`
      );

      if (schemaScalar !== "Boolean") {
        schema[`input in_range${ResourceName}`].push(
          `${field}: ${
            schemaScalar === "String" ? "in_range_string" : "in_range_float"
          }`
        );
      }

      if (hasGeoQueryType && geoType) {
        schema[`input st_${ResourceName}`] = [
          ...schema[`input st_${ResourceName}`],
          `radius_${field}: st_radius`,
          `bbox_${field}: st_bbox`,
          `polygon_${field}: String`,
        ];
        // .push(`${field}: st_radius | st_bbox | String`);
        // .push(`${field}: String`);
      }

      schema[`type ${ResourceName}`].push(
        `${field}: ${schemaScalar}${notnull ? "!" : ""}`
      );

      schema[`input input${ResourceName}`].push(`${field}: ${schemaScalar}`);
      if (primarykey) {
        schema[`input keys${ResourceName}`].push(`${field}: ${schemaScalar}`);
      }
    }

    const subResourceName = ResourceName.includes(COMPLEX_RESOLVER_SEPARATOR)
      ? ResourceName.split(COMPLEX_RESOLVER_SEPARATOR)[1]
      : undefined;
    if (subResourceName) {
      schema[`input in_subquery_${subResourceName}`] = [
        `payload: in${subResourceName}`,
        `context: inputContext`,
      ];
    }

    const spatialType = (st: boolean) => (str: string) =>
      st || !str.startsWith("geo");

    const searchInterfaces = [
      `equal: in${ResourceName}`,
      `gt: in${ResourceName}`,
      `gte: in${ResourceName}`,
      `lt: in${ResourceName}`,
      `lte: in${ResourceName}`,
      `not: in${ResourceName}`,
      `null: in${ResourceName}`,
      `not_null: in${ResourceName}`,

      // STRINGS ONLY
      `like: in${ResourceName}`,

      // ACCEPT ARRAYS
      // accept multiple values
      `in: in_arr_${ResourceName}`,
      `not_in: in_arr_${ResourceName}`,

      // accept DEFINED multiple values {object keys}
      `range: in_range${ResourceName}`,
      `not_range: in_range${ResourceName}`,

      // accept DEFINED multiple values of DEFINED type
      `geo: st_${ResourceName}`,
    ].filter(spatialType(hasGeoQueryType));

    schema[`input search${ResourceName}`] = searchInterfaces;

    const simpleQuery = `
        Search${ResourceName}(
            payload: search${ResourceName}
            context: inputContext
            options: serviceInputOptions
        ): resSearch${ResourceName}
    `;
    const complexQuery = `
        Search${ResourceName}(
            payload: search${ResourceName}
            context: inputContext
            options: serviceInputOptions
            subquery: in_subquery_${subResourceName}
        ): resSearch${ResourceName}
    `;

    if (permit.search) {
      schema.query.push(subResourceName ? complexQuery : simpleQuery);
    }

    if (permit.create) {
      // TODO: can also skip defining the response since it wont be used
      const createResponse = !supportsReturn
        ? `NonReturningSuccessResponse`
        : `resCreate${ResourceName}`;

      schema.mutation.push(`
          Create${ResourceName}(
              payload: [input${ResourceName}!]!
          ): ${createResponse}
      `);

      schema[`type resCreate${ResourceName}`] = `
          sql: String
          debug: JSONB
          data: [${ResourceName}]
      `;
    }

    if (permit.read) {
      schema[`type resRead${ResourceName}`] = `
          sql: String
          debug: JSONB
          data: ${ResourceName}
      `;
    }

    if (permit.update) {
      schema[`type resUpdate${ResourceName}`] = `
          sql: String
          debug: JSONB
          data: ${ResourceName}
      `;
    }

    if (permit.delete) {
      schema[`type resDelete${ResourceName}`] = `
          sql: String
          debug: JSONB
          data: Float
      `;
    }

    if (permit.search) {
      schema[`type resSearch${ResourceName}`] = `
          sql: String
          debug: JSONB
          count: Float
          data: [${ResourceName}]
      `;
    }

    const keys = Object.values(dbResources[name]).filter(
      (item: any) => item.primarykey
    );

    // these types if resource is keyed. else delete related defined types
    if (keys.length) {
      if (permit.read) {
        schema.query.push(`
            Read${ResourceName}(
                payload: keys${ResourceName}!
            ): resRead${ResourceName}
        `);
      }

      if (permit.update) {
        // TODO: can also skip defining the response since it wont be used
        const updateResponse = !supportsReturn
          ? `NonReturningSuccessResponse`
          : `resUpdate${ResourceName}`;

        schema.mutation.push(`
            Update${ResourceName}(
                keys: keys${ResourceName}!,
                payload: in${ResourceName}!
            ): ${updateResponse}
        `);
      }

      if (permit.delete) {
        schema.mutation.push(`
            Delete${ResourceName}(
                payload: keys${ResourceName}!
            ): resDelete${ResourceName}
        `);
      }
    } else {
      delete schema[`input keys${ResourceName}`];
      delete schema[`type resRead${ResourceName}`];
      delete schema[`type resUpdate${ResourceName}`];
      delete schema[`type resDelete${ResourceName}`];
    }

    if (!permit.any) {
      // only the input a published complex resource's subquery argument uses
      for (const key of Object.keys(schema)) {
        if (!before.has(key) && key !== `input in${ResourceName}`) {
          delete schema[key];
        }
      }
    }
  }
  return schema;
};

export const gqlSchema = async ({
  dbResources,
  Resources,
  toSchemaScalar,
  metadata,
  supportsReturn,
  permissions,
}) => {
  // append the complexQueries to the dbResources -- may need to move upstream. or maybe not as its just for the graphql
  Resources.forEach(([name, Resource]: [string, IClassResource]) => {
    if (Resource.hasSubquery) {
      // append a record to `dbResources`
      dbResources[name] = dbResources[getFirstIfSeparated(name)];
    }
  });

  const { query, mutation, ...other } = gqlTypes({
    dbResources,
    toSchemaScalar,
    Resources,
    supportsReturn,
    permissions,
  });

  const items = Object.entries(other).map(
    ([name, definition]) => `
      ${name} {
          ${Array.isArray(definition) ? definition.join(NEW_LINE) : definition}
      }
    `
  );

  const typeDefsString = `
        type Query {
            service_healthz: serviceAppHealthz
            ${query.join(NEW_LINE)}
        }

        type serviceAppMetadata {
          appShortName: String
          title: String
          description: String
          termsOfService: String
          name: String
          email: String
          url: String
          servers: [String]
          appName: String
          routerPrefix: String
        }

        type serviceAppDataBaseInfo {
          dialect: String
          version: String
          pageLimit: Float
        }

        type NonReturningSuccessResponseData {
          success: Boolean
        }

        type NonReturningSuccessResponse {
          sql: String
          debug: JSONB
          data: NonReturningSuccessResponseData
        }

        type serviceAppHealthz {
            serviceVersion: String
            timestamp: Float
            metadata: serviceAppMetadata
            db_info: serviceAppDataBaseInfo
        }

        input in_range_string {
          min: String
          max: String
        }

        input in_range_float {
          min: Float
          max: Float
        }

        input st_radius {
          long: Float
          lat: Float
          meters: Float
        }

        input st_bbox {
          xMin: Float
          yMin: Float
          xMax: Float
          yMax: Float
        }

        input inputContext {
          separator: String
          seperator: String @deprecated(reason: "misspelled; use separator")
          notWhere: Boolean
          statementContext: String
          orderBy: String
          distinct: Boolean
          page: Float
          limit: Float
        }


        input serviceInputOptions {
          count: Boolean
        }
        type serviceResponseBase {
          count: Float
          sql: String
          debug: JSONB
        }

        scalar serviceCoordinates

        type servicePointGeometry {
            type: String!
            coordinates: serviceCoordinates!
        }

        # these are for jsonb cases where you do not care to fully type
        scalar JSONB


        ${items.join(NEW_LINE)}

    `;

  const mutationSchema = `
        type Mutation {
            ${mutation.join(NEW_LINE)}
        }
    `;

  // the complete SDL: published at GET /schema and used to build the schema
  // (1.x published it without the Mutation type: O28)
  const sdl = mutation.length
    ? [typeDefsString, NEW_LINE, mutationSchema].join(NEW_LINE)
    : typeDefsString;

  // a parse failure carries the SDL for the caller to log (setup turns it
  // into a StartupError). It used to write two debug files into the working
  // directory, which on a read-only filesystem failed and replaced the parse
  // error with EROFS / EACCES (P26)
  let typeDefs;
  try {
    typeDefs = gql(sdl);
  } catch (err) {
    throw Object.assign(err, { code: "INVALID_GRAPHQL_SCHEMA", sdl });
  }

  return {
    typeDefsString: sdl,
    typeDefs,
  };
};
