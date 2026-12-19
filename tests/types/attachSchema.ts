import { Mongo } from 'meteor/mongo'

const Books = new Mongo.Collection<{ _id: string }>('books')

// @ts-expect-error a number is not a schema
Books.attachSchema(123)
// @ts-expect-error a string is not a schema
Books.attachSchema('nope')

Books.attachSchema({ validate() {} })
Books.attachSchema({ title: { type: String } }, { selector: { type: 'book' } })
