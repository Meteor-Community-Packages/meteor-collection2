import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { EJSON } from 'meteor/ejson';

// Lazy loader for SimpleSchema (weak dependency)
// Using Package global allows collection2 to work without SimpleSchema installed
let _SimpleSchema = null;
const getSimpleSchema = () => {
  if (_SimpleSchema) return _SimpleSchema;
  // Check if the weak dependency is loaded via Package global
  if (typeof Package !== 'undefined' && Package['aldeed:simple-schema']) {
    const pkg = Package['aldeed:simple-schema'];
    // Handle both ES6 default export and named export patterns
    _SimpleSchema = pkg.default || pkg.SimpleSchema || pkg;
    return _SimpleSchema;
  }
  return null;
};
import {
  mergeSelectorAndSet,
  isInsertType,
  isUpdateType,
  isUpsertType,
  isObject,
  isEqual
} from './lib';
import { detectSchemaType } from './schemaDetectors';
import { createSimpleSchemaAdapter as simpleSchemaAdapter } from './adapters/simpleSchema';
import { createZodAdapter as zodAdapter } from './adapters/zod';
import { createAjvAdapter as ajvAdapter } from './adapters/ajv';

const meteorVersion = Meteor.release === 'none' ? ["3", "3"] : Meteor.release.split('@')[1].split('.');
const meteorMajor = Number.parseInt(meteorVersion[0], 10);
const meteorMinor = Number.parseInt(meteorVersion[1].split('-')[0], 10);
const noAsyncAllow = meteorMajor > 3 || (meteorMajor === 3 && meteorMinor >= 1);

// Meteor.userId only exists when accounts-base is installed. Calling it anyway and
// catching the TypeError on every write is measurably slow, so check for it first.
// With accounts-base it still throws outside of a method or publication.
const getUserId = () => {
  if (typeof Meteor.userId !== 'function') return null;
  try {
    // https://github.com/aldeed/meteor-collection2/issues/175
    return Meteor.userId();
  } catch (err) {
    return null;
  }
};

// The error a failed write is reported with is rebuilt from the validation
// context, so keep the error that was actually thrown reachable.
const withCause = (error, cause) => {
  try {
    Object.defineProperty(error, 'cause', {
      value: cause,
      configurable: true,
      writable: true
    });
  } catch (e) {}
  return error;
};

const C2 = {};
C2._validators = {};
C2._validatorProperty = '__collection2Validator';

C2._setSchemaValidator = (schema, validator) => {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }

  try {
    Object.defineProperty(schema, C2._validatorProperty, {
      value: validator,
      configurable: true,
      writable: true
    });
  } catch (e) {
    schema[C2._validatorProperty] = validator;
  }

  return schema;
};

C2._getValidatorForSchema = (schema) => {
  if (schema && schema[C2._validatorProperty]) {
    return schema[C2._validatorProperty];
  }

  return C2._detectSchemaType(schema);
};

C2.init = self => {
  self._c2 = self._c2 || Object.create(null);
  self._c2.schemas = self._c2.schemas || [null];
  return self;
};

C2.validator = schema => C2._getValidatorForSchema(schema);

// Helper function to detect schema type and return the appropriate validator
C2._getValidator = () => {
  // Try to load validators for known schema libraries
  try {
    // Check for SimpleSchema (lazy loaded)
    const SimpleSchema = getSimpleSchema();
    if (SimpleSchema) {
      C2._validators.SimpleSchema = C2._validators.SimpleSchema || simpleSchemaAdapter(SimpleSchema);
    }
  } catch (e) {
    console.error('Error loading schema validators:', e);
  }

  return null;
}

/**
 * @private
 * @param {SimpleSchema|Object} schema
 * @returns {Object} Schema validator
 */
C2._detectSchemaType = function(schema) {
  // Use the centralized schema detection functions
  const schemaType = detectSchemaType(schema);

  switch (schemaType) {
    case 'SimpleSchema': {
      const SimpleSchema = getSimpleSchema();
      if (!SimpleSchema) {
        throw new Error(
          'SimpleSchema schema detected but aldeed:simple-schema package is not installed. ' +
          'Run: meteor add aldeed:simple-schema'
        );
      }
      if (!C2._validators.SimpleSchema) {
        C2._validators.SimpleSchema = simpleSchemaAdapter(SimpleSchema);
      }
      C2._setSchemaValidator(schema, C2._validators.SimpleSchema);
      return C2._validators.SimpleSchema;
    }

    case 'zod':
      if (!C2._validators.zod) {
        C2._validators.zod = zodAdapter({
          ZodType: function() {}, // Dummy constructor for instanceof checks
          object: (obj) => obj // Simplified for detection purposes
        });
      }

      // Ensure the schema has necessary methods by enhancing it
      if (C2._validators.zod.enhance && typeof C2._validators.zod.enhance === 'function') {
        schema = C2._validators.zod.enhance(schema);
      }

      C2._setSchemaValidator(schema, C2._validators.zod);
      return C2._validators.zod;

    case 'zod3':
      throw new Error('Collection2 5 requires Zod 4. Upgrade the zod npm package to version 4.');

    case 'ajv':
      if (!C2._validators.ajv) {
        C2._validators.ajv = ajvAdapter(function() {}); // Dummy constructor
      }

      // Ensure the schema has necessary methods by enhancing it
      if (C2._validators.ajv.enhance && typeof C2._validators.ajv.enhance === 'function') {
        schema = C2._validators.ajv.enhance(schema);
      }

      C2._setSchemaValidator(schema, C2._validators.ajv);
      return C2._validators.ajv;

    default: {
      // If we can't detect the schema type, default to SimpleSchema if available
      const SimpleSchema = getSimpleSchema();
      if (SimpleSchema) {
        if (!C2._validators.SimpleSchema) {
          C2._validators.SimpleSchema = simpleSchemaAdapter(SimpleSchema);
        }
        return C2._validators.SimpleSchema;
      }

      throw new Error(
        'Cannot determine schema type. Make sure you have a supported schema library installed:\n' +
        '  - SimpleSchema: meteor add aldeed:simple-schema\n' +
        '  - Zod: meteor npm install zod\n' +
        '  - AJV: meteor npm install ajv'
      );
    }
  }
};

C2.schemas = (self) => {
  if (!self._c2) {
    C2.init(self);
  }
  return self._c2.schemas;
}

Object.assign(Collection2, { isInsertType, isUpsertType, isUpdateType })

/**
 * Mongo.Collection.prototype.attachSchema
 * @param {SimpleSchema|Object} ss - SimpleSchema instance or a schema definition object
 *    from which to create a new SimpleSchema instance
 * @param {Object} [options]
 * @param {Boolean} [options.transform=false] Set to `true` if your document must be passed
 *    through the collection's transform to properly validate.
 * @param {Boolean} [options.replace=false] Set to `true` to replace any existing schema instead of combining
 * @param {Object} [options.selector]
 * @return {undefined}
 *
 * Use this method to attach a schema to a collection created by another package,
 * such as Meteor.users. It is most likely unsafe to call this method more than
 * once for a single collection, or to call this for a collection that had a
 * schema object passed to its constructor.
 */
Mongo.Collection.prototype.attachSchema = function c2AttachSchema(ss, options) {
    options = options || Object.create(null);

    const self = this;

    // Detect schema type and get appropriate validator
    const validator = C2._detectSchemaType(ss);

    // Allow passing just the schema object
    if (!validator.is(ss)) {
      ss = validator.create(ss);
    } else if (typeof validator.enhance === 'function') {
      ss = validator.enhance(ss);
    }
    C2._setSchemaValidator(ss, validator);

    function attachTo(obj) {
      // we need an array to hold multiple schemas
      // position 0 is reserved for the "base" schema
      C2.init(obj);

      const allSchemas = C2.schemas(obj);

      if (typeof options.selector === 'object') {
        // Selector Schemas

        // Extend selector schema with base schema
        const base = allSchemas[0];
        if (base) {
          ss = validator.extend(base.schema, ss);
        }

        // Index of existing schema with identical selector
        let index;

        // Loop through existing schemas with selectors,
        for (index = allSchemas.length - 1; index > 0; index--) {
          const current = allSchemas[index];
          if (current && isEqual(current.selector, options.selector)) break;
        }

        if (index <= 0) {
          // We didn't find the schema in our array - push it into the array
          allSchemas.push({
            schema: ss,
            selector: options.selector
          });
        }
        else {
          // We found a schema with an identical selector in our array,
          if (options.replace === true) {
            // Replace existing selector schema with new selector schema
            allSchemas[index].schema = ss;
          }
          else {
            // Extend existing selector schema with new selector schema.
            allSchemas[index].schema = validator.extend(
              allSchemas[index].schema,
              ss
            );
          }
        }
      } else {
        // Base Schema
        if (options.replace === true) {
          // Replace base schema and delete all other schemas
          obj._c2.schemas = [{
            schema: ss,
            selector: options.selector
          }];
        } else {
          // Set base schema if not yet set
          if (!allSchemas[0]) {
            allSchemas[0] = { schema: ss, selector: undefined };
            return allSchemas[0];
          }
          // Extend base schema and therefore extend all schemas
          allSchemas.forEach((schema, i) => {
            if (allSchemas[i]) {
              allSchemas[i].schema = validator.extend(
                allSchemas[i].schema,
                ss
              );
            }
          });
        }
      }
    }

    attachTo(self);
    // Attach the schema to the underlying LocalCollection, too
    if (self._collection instanceof LocalCollection) {
      C2.init(self._collection);
      attachTo(self._collection);
    }

    defineDeny(self, options);
    keepInsecure(self);

    Collection2.emit('schema.attached', self, ss, options);
  };

  for (const obj of [Mongo.Collection, LocalCollection]) {
    /**
     * simpleSchema
     * @description function detect the correct schema by given params. If it
     * detects multi-schema presence in the collection, then it made an attempt to find a
     * `selector` in args
     * @param {Object} doc - It could be <update> on update/upsert or document
     * itself on insert/remove
     * @param {Object} [options] - It could be <update> on update/upsert etc
     * @param {Object} [query] - it could be <query> on update/upsert
     * @return {Object} Schema
     */
    obj.prototype.c2Schema = function (doc, options, query) {
      const self = this;
      if (!self._c2) return null;
      if (self._c2._schema) return self._c2._schema;

      const allSchemas = C2.schemas(self);

      if (allSchemas && allSchemas.length > 0) {
        let schema, selector, target;
        // Position 0 reserved for base schema
        for (let i = 1; i < allSchemas.length; i++) {
          schema = allSchemas[i];
          selector = Object.keys(schema.selector)[0];

          // We will set this to undefined because in theory, you might want to select
          // on a null value.
          target = undefined;
          // here we are looking for selector in different places
          // $set should have more priority here
          if (doc.$set && typeof doc.$set[selector] !== 'undefined') {
            target = doc.$set[selector];
          } else if (typeof doc[selector] !== 'undefined') {
            target = doc[selector];
          } else if (options && options.selector) {
            target = options.selector[selector];
          } else if (query && query[selector]) {
            // on upsert/update operations
            target = query[selector];
          }

          // we need to compare given selector with doc property or option to
          //  find the right schema
          if (target !== undefined && target === schema.selector[selector]) {
            return schema.schema;
          }
        }
        if (allSchemas[0]) {
          return allSchemas[0].schema;
        } else {
          throw new Error('No default schema');
        }
      }

      return null;
    };

    obj.prototype.simpleSchema = obj.prototype.c2Schema;
  }

async function getArgumentsAndValidationContext(methodName, args) {
    let options = isInsertType(methodName) ? args[1] : args[2];

    // Support missing options arg
    if (!options || typeof options === 'function') {
       options = {};
    }

    let validationContext = {};
    let validator;
    let validatedArgs = args;
    if (this._c2 && options.bypassCollection2 !== true) {
       const userId = getUserId();

       [validatedArgs, validationContext, validator] = await doValidateAsync({
         collection: this,
         type: methodName,
         args,
         getAutoValues: Meteor.isServer || this._connection === null, // getAutoValues
         userId,
         isFromTrustedCode: Meteor.isServer // isFromTrustedCode
       });

       if (!validatedArgs) return [null, validationContext, validator];
    } else {
       // We still need to adjust args because insert does not take options
       if (isInsertType(methodName) && typeof validatedArgs[1] !== 'function') validatedArgs.splice(1, 1);
    }

    return [validatedArgs, validationContext, validator];
   }

   function _methodMutation(async, methodName) {
    const _super = Meteor.isFibersDisabled
       ? Mongo.Collection.prototype[methodName]
       : Mongo.Collection.prototype[methodName.replace('Async', '')];

    if (!_super) return;

    Mongo.Collection.prototype[methodName] = function (...args) {
      let options = isInsertType(methodName) ? args[1] : args[2];

      // Support missing options arg
      if (!options || typeof options === 'function') {
        options = {};
      }

      let validationContext = {};
      let validator;
      let error;
      if (this._c2 && options.bypassCollection2 !== true) {
        const userId = getUserId();

        [args, validationContext, validator] = doValidateSync({
          collection: this,
          type: methodName,
          args,
          getAutoValues: Meteor.isServer || this._connection === null, // getAutoValues
          userId,
          isFromTrustedCode: Meteor.isServer // isFromTrustedCode
        });

        if (!args) {
          // doValidate already called the callback or threw the error, so we're done.
          // But insert should always return an ID to match core behavior.
          return isInsertType(methodName) ? this._makeNewID() : undefined;
        }
      } else {
        // We still need to adjust args because insert does not take options
        if (isInsertType(methodName) && typeof args[1] !== 'function') args.splice(1, 1);
      }

      if (async && !Meteor.isFibersDisabled) {
        try {
          this[methodName.replace('Async', '')].isCalledFromAsync = true;
          _super.isCalledFromAsync = true;
          return Promise.resolve(_super.apply(this, args));
        } catch (err) {
          // Without a validator nothing was validated (bypassCollection2), so
          // there is no validation context to rebuild the error from.
          if (this._c2 && validator) {
            const addValidationErrorsPropName =
              typeof validationContext.addValidationErrors === 'function'
                ? 'addValidationErrors'
                : 'addInvalidKeys';
            parsingServerError([err], validationContext, addValidationErrorsPropName, validator);
            error = withCause(
              getErrorObject(validationContext, err.message, err.code, validator),
              err
            );
            return Promise.reject(error);
          }

          return Promise.reject(err);
        }
      } else {
        return _super.apply(this, args);
      }
    };
  }

  function _methodMutationAsync(methodName) {
    const _super = Mongo.Collection.prototype[methodName];
    Mongo.Collection.prototype[methodName] = async function (...args) {
       const [validatedArgs, validationContext, validator] = await getArgumentsAndValidationContext.call(this, methodName, args);

       if (!validatedArgs) {
         return isInsertType(methodName) ? this._makeNewID() : undefined;
       }

       try {
         return await _super.apply(this, validatedArgs);
       } catch (err) {
        // Without a validator nothing was validated: either the collection has no
        // schema or the write used bypassCollection2. There is no validation
        // context to rebuild the error from, so do not change it.
        if (!this._c2 || !validator) throw err;

        const addValidationErrorsPropName =
          typeof validationContext.addValidationErrors === 'function'
            ? 'addValidationErrors'
            : 'addInvalidKeys';
        parsingServerError([err], validationContext, addValidationErrorsPropName, validator);
        throw withCause(getErrorObject(validationContext, err.message, err.code, validator), err);
       }
    };
   }


  // Wrap DB write operation methods
if (Mongo.Collection.prototype.insertAsync) {
  if (Meteor.isFibersDisabled) {
    ['insertAsync', 'updateAsync'].forEach(_methodMutationAsync.bind(this));
  } else {
    ['insertAsync', 'updateAsync'].forEach(_methodMutation.bind(this, true));
  }
}
['insert', 'update'].forEach(_methodMutation.bind(this, false));

/*
 * Private
 */

function* doValidateSteps({
  collection,
  type,
  args = [],
  getAutoValues,
  userId,
  isFromTrustedCode,
  async = false
}) {
    let doc, callback, error, options, selector;

    if (!args.length) {
      throw new Error(type + ' requires an argument');
    }

    // Gather arguments and cache the selector
    if (isInsertType(type)) {
      doc = args[0];
      options = args[1];
      callback = args[2];

      // The real insert doesn't take options
      if (typeof options === 'function') {
        args = [doc, options];
      } else if (typeof callback === 'function') {
        args = [doc, callback];
      } else {
        args = [doc];
      }
    } else if (isUpdateType(type)) {
      selector = args[0];
      doc = args[1];
      options = args[2];
      callback = args[3];
    } else {
      throw new Error('invalid type argument');
    }

    const validatedObjectWasInitiallyEmpty = Object.keys(doc).length === 0;

    // Support missing options arg
    if (!callback && typeof options === 'function') {
      callback = options;
      options = {};
    }
    options = options || Object.create(null);

    const last = args.length - 1;

    const hasCallback = typeof args[last] === 'function';

    // If update was called with upsert:true, flag as an upsert
    const isUpsert = isUpdateType(type) && options.upsert === true;

    // we need to pass `doc` and `options` to `simpleSchema` method, that's why
    // schema declaration moved here
    let schema = collection.c2Schema(doc, options, selector);
    const validator = C2._getValidatorForSchema(schema);
    const isLocalCollection = collection._connection === null;

    // On the server and for local collections, we allow passing `getAutoValues: false` to disable autoValue functions
    if ((Meteor.isServer || isLocalCollection) && options.getAutoValues === false) {
      getAutoValues = false;
    }

    // Process pick/omit options if they are present
    const picks = Array.isArray(options.pick) ? options.pick : null;
    const omits = Array.isArray(options.omit) ? options.omit : null;

    if (picks && omits) {
      // Pick and omit cannot both be present in the options
      throw new Error('pick and omit options are mutually exclusive');
    } else if (picks) {
      schema = schema.pick(...picks);
    } else if (omits) {
      schema = schema.omit(...omits);
    }

    // Determine validation context
    const validationContext = validator.getValidationContext(schema, options.validationContext);

    // Add a default callback function if we're on the client and no callback was given
    if (Meteor.isClient && !callback && !async) {
      // Client can't block, so it can't report errors by exception,
      // only by callback. If they forget the callback, give them a
      // default one that logs the error, so they aren't totally
      // baffled if their writing doesn't work because their database is
      // down.
      callback = function (err) {
        if (err) {
          Meteor._debug(type + ' failed: ' + (err.reason || err.stack));
        }
      };
    }

    // If client validation is fine or is skipped but then something
    // is found to be invalid on the server, we get that error back
    // as a special Meteor.Error that we need to parse.
    if (Meteor.isClient && hasCallback) {
      callback = args[last] = wrapCallbackForParsingServerErrors(validationContext, callback, validator);
    }

    const schemaAllowsId = schema.allowsKey('_id');
    if (isInsertType(type) && !doc._id && schemaAllowsId) {
      doc._id = collection._makeNewID();
    }

    // Get the docId for passing in the autoValue/custom context
    let docId;
    if (isInsertType(type)) {
      docId = doc._id; // might be undefined
    } else if (isUpdateType(type) && selector) {
      docId =
        typeof selector === 'string' || selector instanceof Mongo.ObjectID ? selector : selector._id;
    }

    // If _id has already been added, remove it temporarily if it's
    // not explicitly defined in the schema.
    let cachedId;
    if (doc._id && !schemaAllowsId) {
      cachedId = doc._id;
      delete doc._id;
    }

    const autoValueContext = {
      isInsert: isInsertType(type),
      isUpdate: isUpdateType(type) && options.upsert !== true,
      isUpsert,
      userId,
      isFromTrustedCode,
      docId,
      isLocalCollection
    };

    const extendAutoValueContext = {
      ...((schema._cleanOptions || {}).extendAutoValueContext || {}),
      ...autoValueContext,
      ...options.extendAutoValueContext
    };

    const cleanOptionsForThisOperation = {};
    for (const prop of ['autoConvert', 'filter', 'removeEmptyStrings', 'removeNullsFromArrays', 'trimStrings']) {
      if (typeof options[prop] === 'boolean') {
        cleanOptionsForThisOperation[prop] = options[prop];
      }
    }

    // Preliminary cleaning on both client and server. On the server and for local
    // collections, automatic values will also be set at this point.
    yield {
      operation: 'clean',
      validator,
      args: {
        doc,
        modifier: doc,
        schema,
        type,
        options: {
          mutate: true,
          isModifier: !isInsertType(type),
          ...(schema._cleanOptions || {}),
          ...cleanOptionsForThisOperation,
          extendAutoValueContext,
          getAutoValues
        }
      }
    };

    // We clone before validating because in some cases, we need to adjust the
    // object a bit before validating it. If we adjusted `doc` itself, our
    // changes would persist into the database.
    const docToValidate = {};
    for (const prop in doc) {
      // We omit prototype properties when cloning because they will not be valid
      // and mongo omits them when saving to the database anyway.
      if (Object.prototype.hasOwnProperty.call(doc, prop)) {
        docToValidate[prop] = doc[prop];
      }
    }

    // On the server, upserts are possible; SimpleSchema handles upserts pretty
    // well by default, but it will not know about the fields in the selector,
    // which are also stored in the database if an insert is performed. So we
    // will allow these fields to be considered for validation by adding them
    // to the $set in the modifier, while stripping out query selectors as these
    // don't make it into the upserted document and break validation.
    // This is no doubt prone to errors, but there probably isn't any better way
    // right now.
    //
    // Meteor itself replaces a selector whose _id is present but falsy with a
    // newly generated _id (see Mongo.Collection._rewriteSelector), so none of
    // that selector's fields reach the inserted document and none are validated.
    const selectorIsDiscarded = isObject(selector) && '_id' in selector && !selector._id;
    if (Meteor.isServer && isUpsert && isObject(selector) && !selectorIsDiscarded) {
      const set = docToValidate.$set || {};
      docToValidate.$set = mergeSelectorAndSet(selector, set);

      // allowsKey('_id') is always true for some validators, which is what lets
      // inserts carry an _id. Here the question is whether the schema can
      // validate one.
      const schemaDefinesId =
        typeof validator.definesKey === 'function'
          ? validator.definesKey(schema, '_id')
          : schemaAllowsId;
      if (!schemaDefinesId) delete docToValidate.$set._id;
    }
    // Set automatic values for validation on the client.
    // On the server, we already updated doc with auto values, but on the client,
    // we will add them to docToValidate for validation purposes only.
    // This is because we want all actual values generated on the server.
    if (Meteor.isClient && !isLocalCollection) {
      yield {
        operation: 'clean',
        validator,
        args: {
          doc: docToValidate,
          modifier: docToValidate,
          schema,
          type,
          options: {
            autoConvert: false,
            extendAutoValueContext,
            filter: false,
            getAutoValues: true,
            isModifier: !isInsertType(type),
            mutate: true,
            removeEmptyStrings: false,
            removeNullsFromArrays: false,
            trimStrings: false
          }
        }
      };
    }

    // XXX Maybe move this into SimpleSchema
    if (!validatedObjectWasInitiallyEmpty && Object.keys(docToValidate).length === 0) {
      throw new Error(
        'After filtering out keys not in the schema, your ' +
          (isUpdateType(type) ? 'modifier' : 'object') +
          ' is now empty'
      );
    }

    // Validate doc
    let isValid;
    if (options.validate === false) {
      isValid = true;
    } else {
      isValid = yield {
        operation: 'validate',
        validator,
        args: {
          context: validationContext,
          target: docToValidate,
          options: {
            modifier: isUpdateType(type) || isUpsertType(type),
            upsert: isUpsert,
            extendedCustomContext: {
              isInsert: isInsertType(type),
              isUpdate: isUpdateType(type) && options.upsert !== true,
              isUpsert,
              userId,
              isFromTrustedCode,
              docId,
              isLocalCollection,
              ...(options.extendedCustomContext || {})
            }
          }
        }
      };
    }

    if (isValid) {
      // Add the ID back
      if (cachedId) {
        doc._id = cachedId;
      }

      // Update the args to reflect the cleaned doc
      // XXX not sure if this is necessary since we mutate
      if (isInsertType(type)) {
        args[0] = doc;
      } else {
        args[1] = doc;
      }

      // If callback, set invalidKey when we get a mongo unique error
      if (Meteor.isServer && hasCallback) {
        args[last] = wrapCallbackForParsingMongoValidationErrors(validationContext, args[last], validator);
      }

      return [args, validationContext, validator];
    } else {
      error = getErrorObject(
        validationContext,
        Meteor.settings?.packages?.collection2?.disableCollectionNamesInValidation
          ? ''
          : `in ${collection._name} ${type}`,
        undefined,
        validator
      );
      if (callback) {
        // insert/update/upsert pass `false` when there's an error, so we do that
        callback(error, false);
        return [null, validationContext, validator];
      } else {
        throw error;
      }
    }
  }

  function executeValidationStep(step, async) {
    const method = `${step.operation}${async ? 'Async' : 'Sync'}`;
    if (typeof step.validator[method] !== 'function') {
      throw new Error(
        `${step.validator.name} schemas require Mongo.Collection async mutation methods in Collection2 5`
      );
    }
    return step.validator[method](step.args);
  }

  function doValidateSync(options) {
    const steps = doValidateSteps({ ...options, async: false });
    let result = steps.next();
    while (!result.done) {
      result = steps.next(executeValidationStep(result.value, false));
    }
    return result.value;
  }

  async function doValidateAsync(options) {
    const steps = doValidateSteps({ ...options, async: true });
    let result = steps.next();
    while (!result.done) {
      result = steps.next(await executeValidationStep(result.value, true));
    }
    return result.value;
  }

  function getErrorObject(context, appendToMessage = '', code, validator) {
    validator = validator || C2._getValidatorForSchema(context?.schema);

    // If the validator has a getErrorObject method, use it
    if (validator && typeof validator.getErrorObject === 'function') {
      return validator.getErrorObject(context, appendToMessage, code);
    }

    // If we get here, it means we couldn't find a validator or the validator doesn't have a getErrorObject method
    // This indicates a problem with schema detection or adapter implementation
    throw new Error('No validator found or validator does not implement getErrorObject method. ' +
                   'This indicates a problem with schema detection or adapter implementation.');
  }

  function addUniqueError(context, errorMessage) {
    const name = errorMessage.split('c2_')[1].split(' ')[0];
    const val = errorMessage.split('dup key:')[1].split('"')[1];

    const addValidationErrorsPropName =
      typeof context.addValidationErrors === 'function' ? 'addValidationErrors' : 'addInvalidKeys';
    context[addValidationErrorsPropName]([
      {
        name,
        type: 'notUnique',
        value: val
      }
    ]);
  }

  function parsingServerError(args, validationContext, addValidationErrorsPropName, validator) {
    const error = args[0];
    // Handle our own validation errors
    if (
      error instanceof Meteor.Error &&
      error.error === 400 &&
      error.reason === 'INVALID' &&
      typeof error.details === 'string'
    ) {
      const invalidKeysFromServer = EJSON.parse(error.details);
      validationContext[addValidationErrorsPropName](invalidKeysFromServer);
      args[0] = getErrorObject(validationContext, '', undefined, validator);
    } else if (
      error instanceof Meteor.Error &&
      // Handle Mongo unique index errors, which are forwarded to the client as 409 errors
      error.error === 409 &&
      error.reason &&
      error.reason.indexOf('E11000') !== -1 &&
      error.reason.indexOf('c2_') !== -1
    ) {
      addUniqueError(validationContext, error.reason);
      args[0] = getErrorObject(validationContext, '', undefined, validator);
    }
  }

  function wrapCallbackForParsingMongoValidationErrors(validationContext, cb, validator) {
    return function wrappedCallbackForParsingMongoValidationErrors(...args) {
      const error = args[0];
      if (
        error &&
        ((error.name === 'MongoError' && error.code === 11001) ||
          error.message.indexOf('MongoError: E11000') !== -1) &&
        error.message.indexOf('c2_') !== -1
      ) {
        addUniqueError(validationContext, error.message);
        args[0] = getErrorObject(validationContext, '', undefined, validator);
      }
      return cb.apply(this, args);
    };
  }

  function wrapCallbackForParsingServerErrors(validationContext, cb, validator) {
    const addValidationErrorsPropName =
      typeof validationContext.addValidationErrors === 'function'
        ? 'addValidationErrors'
        : 'addInvalidKeys';
    return function wrappedCallbackForParsingServerErrors(...args) {
      parsingServerError(args, validationContext, addValidationErrorsPropName, validator);
      return cb.apply(this, args);
    };
  }

  const alreadyInsecure = {};

  function keepInsecure(c) {
    // If insecure package is in use, we need to add allow rules that return
    // true. Otherwise, it would seemingly turn off insecure mode.
    if (Package && Package.insecure && !alreadyInsecure[c._name]) {
      const allow = {
        insert: function () {
          return true;
        },
        update: function () {
          return true;
        },
        remove: function () {
          return true;
        },
        fetch: [],
        transform: null
      };

      if (Meteor.isFibersDisabled && !noAsyncAllow) {
        Object.assign(allow, {
          insertAsync: allow.insert,
          updateAsync: allow.update,
          removeAsync: allow.remove
        });
      }

      c.allow(allow);

      alreadyInsecure[c._name] = true;
    }
    // If insecure package is NOT in use, then adding the two deny functions
    // does not have any effect on the main app's security paradigm. The
    // user will still be required to add at least one allow function of her
    // own for each operation for this collection. And the user may still add
    // additional deny functions, but does not have to.
  }

C2.alreadyDefined = {};

function defineDeny(collection, options) {
  if (C2.alreadyDefined[collection._name]) {
    return false; // no definition added;
  }
  const isLocalCollection = collection._connection === null;

  // First, define deny functions to extend doc with the results of clean
  // and auto-values. This must be done with "transform: null" or we would be
  // extending a clone of doc and therefore have no effect.
  const firstDeny = {
    insert: async function (userId, doc) {
      // Referenced doc is cleaned in place
      const schema = collection.c2Schema(doc);
      const validator = C2._getValidatorForSchema(schema);
      await validator.cleanAsync({ doc, schema, userId, isLocalCollection, type: 'insert' });
      return false;
    },
    update: async function (userId, doc, fields, modifier) {
      // Referenced modifier is cleaned in place
      const schema = collection.c2Schema(modifier, null, doc);
      const validator = C2._getValidatorForSchema(schema);
      await validator.cleanAsync({ userId, doc, fields, modifier, schema, type: 'update' });
      return false;
    },
    fetch: ['_id'],
    transform: null
  };

      if (Meteor.isFibersDisabled && !noAsyncAllow) {
        Object.assign(firstDeny, {
          insertAsync: firstDeny.insert,
          updateAsync: firstDeny.update
        });
      }

  collection.deny(firstDeny);

  // Second, define deny functions to validate again on the server
  // for client-initiated inserts and updates. These should be
  // called after the clean/auto-value functions since we're adding
  // them after. These must *not* have "transform: null" if options.transform is true because
  // we need to pass the doc through any transforms to be sure
  // that custom types are properly recognized for type validation.
  const secondDeny = {
    insert: async function (userId, doc) {
      // We pass the false options because we will have done them on the client if desired
      await doValidateAsync({
        collection,
        type: 'insert',
        args: [
          doc,
          {
            trimStrings: false,
            removeEmptyStrings: false,
            filter: false,
            autoConvert: false,
            selector: doc
          },
          function (error) {
            if (error) {
              throw new Meteor.Error(400, 'INVALID', EJSON.stringify(error.invalidKeys));
            }
          }
        ],
        getAutoValues: false, // getAutoValues
        userId,
        isFromTrustedCode: false // isFromTrustedCode
      });

      return false;
    },
    update: async function (userId, doc, fields, modifier) {
      // NOTE: This will never be an upsert because client-side upserts
      // are not allowed once you define allow/deny functions.
      // We pass the false options because we will have done them on the client if desired
      await doValidateAsync({
        collection,
        type: 'update',
        args: [
          { _id: doc && doc._id },
          modifier,
          {
            trimStrings: false,
            removeEmptyStrings: false,
            filter: false,
            autoConvert: false,
            selector: doc
          },
          function (error) {
            if (error) {
              throw new Meteor.Error(400, 'INVALID', EJSON.stringify(error.invalidKeys));
            }
          }
        ],
        getAutoValues: false, // getAutoValues
        userId,
        isFromTrustedCode: false // isFromTrustedCode
      });

      return false;
    },
    fetch: ['_id'],
    ...(options.transform === true ? {} : { transform: null })
  };

      if (Meteor.isFibersDisabled && !noAsyncAllow) {
        Object.assign(secondDeny, {
          insertAsync: secondDeny.insert,
          updateAsync: secondDeny.update
        });
      }

  collection.deny(secondDeny);

  // note that we've already done this collection so that we don't do it again
  // if attachSchema is called again
  C2.alreadyDefined[collection._name] = true;
  return true; // new definition added
}
