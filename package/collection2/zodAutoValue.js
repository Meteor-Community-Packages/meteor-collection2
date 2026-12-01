const zodAutoValues = new WeakMap();

// Counts registrations so that anything cached about "does this schema contain
// an autoValue" can tell when it is out of date.
let registrations = 0;
export const getZodAutoValueRegistrations = () => registrations;

export const autoValue = (schema, fn) => {
  if (!schema || typeof schema !== 'object' || typeof fn !== 'function') {
    throw new TypeError('Collection2.autoValue requires a Zod schema and a function');
  }

  zodAutoValues.set(schema, fn);
  registrations++;
  return schema;
};

export const getZodAutoValue = schema => zodAutoValues.get(schema);
