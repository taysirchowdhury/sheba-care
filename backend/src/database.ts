import mongoose from 'mongoose';

export async function connectDatabase(uri = process.env.MONGODB_URI, name = process.env.MONGODB_DB) {
  if (!uri || !/^mongodb(?:\+srv)?:\/\//.test(uri)) {
    throw new Error('Set MONGODB_URI in backend/.env.');
  }
  if (!name || !/^sheba_care_[a-z0-9_]{1,27}$/.test(name)) {
    throw new Error('Set MONGODB_DB to a valid Sheba-Care database name.');
  }
  return mongoose.createConnection(uri, {
    dbName: name,
    autoCreate: false,
    autoIndex: false,
    serverSelectionTimeoutMS: 8000,
    maxPoolSize: 8,
  }).asPromise();
}
