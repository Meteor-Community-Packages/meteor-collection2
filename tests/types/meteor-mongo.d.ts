// Minimal stand-in for the declarations `meteor types` generates.
declare module 'meteor/mongo' {
  export namespace Mongo {
    class Collection<T> {
      constructor(name: string)
    }
  }
}
