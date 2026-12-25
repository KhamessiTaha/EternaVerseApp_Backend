"use strict";

// Points Mongoose models at a LocalStore instead of MongoDB.
//
// Mongoose routes every read and write through `Model.collection` (a thin
// wrapper over the driver's Collection). Overriding just those methods keeps
// the whole of Mongoose in play - document casting, defaults, validation,
// pre/post hooks, timestamps, versioning and the minimal $set deltas `save()`
// computes - so route code behaves the same offline as it does on Atlas.

const { LocalStore } = require("./localStore");

// Driver methods the collection wrapper exposes. Anything the store does not
// implement throws, rather than falling through to Mongoose's buffering
// (which would wait forever for a connection that never comes).
const DRIVER_METHODS = [
  "insertOne", "insertMany", "findOne", "find", "countDocuments", "estimatedDocumentCount",
  "updateOne", "updateMany", "deleteOne", "deleteMany", "replaceOne", "bulkWrite",
  "findOneAndUpdate", "findOneAndDelete", "findOneAndReplace", "aggregate", "distinct",
  "watch", "createIndex", "createIndexes", "dropIndex", "dropIndexes", "listIndexes", "indexes",
];

function uniqueIndexesOf(schema) {
  return schema.indexes()
    .filter(([, options]) => options && options.unique && !options.sparse && !options.partialFilterExpression)
    .map(([fields]) => Object.keys(fields));
}

function attachModel(store, Model) {
  const local = store.collection(Model.collection.name, uniqueIndexesOf(Model.schema));
  const target = Model.collection;
  for (const method of DRIVER_METHODS) {
    target[method] = typeof local[method] === "function"
      ? local[method].bind(local)
      : () => { throw new Error(`localStore: ${Model.modelName}.collection.${method} is not supported offline`); };
  }
  return local;
}

function useLocalStorage(dataDir, models) {
  const store = new LocalStore(dataDir);
  for (const Model of models) attachModel(store, Model);
  return store;
}

module.exports = { useLocalStorage, attachModel, uniqueIndexesOf };
