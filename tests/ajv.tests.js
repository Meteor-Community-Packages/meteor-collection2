/* eslint-env mocha */
import expect from 'expect'
import { Meteor } from 'meteor/meteor'
import { Mongo } from 'meteor/mongo'
import { callMongoMethod } from './helper'

describe('using ajv', () => {
  it('attach and get ajv for normal collection', function () {
    ['ajvMc1', null].forEach(name => {
      const mc = new Mongo.Collection(name, Meteor.isClient ? { connection: null } : undefined);

      mc.attachSchema({
        type: "object",
        properties: { foo: { type: "string" } },
        required: ["foo"],
        additionalProperties: false,
      });

      // Check if the schema was correctly detected as an AJV schema
      expect(mc.c2Schema()).toBeDefined();
      expect(mc.c2Schema().type).toBe("object");
      expect(mc.c2Schema().properties.foo.type).toBe("string");
    });
  });

  it('handles prototype-less objects', async function () {
    const prototypelessTest = new Mongo.Collection(
      'prototypelessTestAjv',
      Meteor.isClient ? { connection: null } : undefined
    );

    prototypelessTest.attachSchema({
      type: "object",
      properties: { foo: { type: "string" } },
      required: ["foo"],
      additionalProperties: false,
    });

    const prototypelessObject = Object.create(null);
    prototypelessObject.foo = 'bar';

    await callMongoMethod(prototypelessTest, 'insert', [prototypelessObject]);
  });

  if (Meteor.isServer) {
    it('rethrows the original error when a bypassed write fails', async function () {
      const collection = new Mongo.Collection(`ajv_write_errors_${Date.now()}`);
      collection.attachSchema({
        type: "object",
        properties: { _id: { type: "string" }, foo: { type: "string" } },
        required: ["foo"],
        additionalProperties: false,
      });
      await collection.insertAsync({ _id: 'a', foo: 'first' });

      let error;
      try {
        await collection.insertAsync({ _id: 'a', foo: 'second' }, { bypassCollection2: true });
      } catch (e) {
        error = e;
      }

      expect(error.name).toBe('MongoServerError');
      expect(error.code).toBe(11000);

      let validatedError;
      try {
        await collection.insertAsync({ _id: 'a', foo: 'second' });
      } catch (e) {
        validatedError = e;
      }

      expect(validatedError.name).toBe('ValidationError');
      expect(validatedError.code).toBe(11000);
      expect(validatedError.message).toMatch(/^Failed validation E11000 duplicate key error/);
    });
  }
})
