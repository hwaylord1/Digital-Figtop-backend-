/**
 * copy-collection.js
 *
 * Copy one or more collections from a SOURCE MongoDB to a TARGET MongoDB.
 * Data is copied intact (including original _id values).
 *
 * Usage examples:
 *
 *   # Copy a single collection
 *   node scripts/copy-collection.js --collection=users
 *
 *   # Copy multiple collections
 *   node scripts/copy-collection.js --collection=users,deposits,widthdraws
 *
 *   # Copy ALL collections from source database
 *   node scripts/copy-collection.js --all
 *
 * Configuration (use .env or environment variables):
 *   SOURCE_MONGODB_URI=mongodb+srv://user:pass@source-cluster.../source_db
 *   TARGET_MONGODB_URI=mongodb+srv://user:pass@target-cluster.../target_db
 *
 * Optional flags:
 *   --drop          Drop the target collection before copying (default: false)
 *   --batch=500     Batch size for inserts (default: 500)
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { MongoClient } = require('mongodb');
const path = require('path');

// ---------- Configuration ----------
const SOURCE_URI = process.env.SOURCE_MONGODB_URI || process.env.MONGODB_URI;
const TARGET_URI = process.env.TARGET_MONGODB_URI;

// Parse CLI arguments
const args = process.argv.slice(2);
const getArg = (name) => {
  const found = args.find(a => a.startsWith(`--${name}=`));
  return found ? found.split('=').slice(1).join('=') : null;
};
const hasFlag = (name) => args.includes(`--${name}`);

const collectionArg = getArg('collection');
const copyAll = hasFlag('all');
const shouldDrop = hasFlag('drop');
const batchSize = parseInt(getArg('batch') || '500', 10);

if (!SOURCE_URI) {
  console.error('\nERROR: SOURCE_MONGODB_URI (or MONGODB_URI) is not set in your .env file.');
  process.exit(1);
}
if (!TARGET_URI) {
  console.error('\nERROR: TARGET_MONGODB_URI is not set in your .env file.');
  console.error('Add it like this:');
  console.error('  TARGET_MONGODB_URI=mongodb+srv://user:password@cluster.xxxxx.mongodb.net/pius\n');
  process.exit(1);
}

if (!copyAll && !collectionArg) {
  console.error('\nERROR: Specify --collection=name or --all');
  console.error('Examples:');
  console.error('  node scripts/copy-collection.js --collection=users');
  console.error('  node scripts/copy-collection.js --collection=users,deposits,widthdraws');
  console.error('  node scripts/copy-collection.js --all\n');
  process.exit(1);
}

// ---------- Helpers ----------
function maskUri(uri) {
  try {
    return uri.replace(/\/\/([^:]+):([^@]+)@/, '//$1:****@');
  } catch {
    return uri;
  }
}

async function copyCollection(sourceDb, targetDb, collName) {
  const sourceColl = sourceDb.collection(collName);
  const targetColl = targetDb.collection(collName);

  const total = await sourceColl.countDocuments();
  console.log(`\n→ Collection: ${collName}  (${total} documents)`);

  if (total === 0) {
    console.log('  (empty – skipped)');
    return { name: collName, copied: 0, skipped: true };
  }

  if (shouldDrop) {
    console.log('  Dropping existing target collection...');
    await targetColl.drop().catch(() => {}); // ignore if doesn't exist
  }

  let copied = 0;
  const cursor = sourceColl.find({}).batchSize(batchSize);

  let batch = [];
  for await (const doc of cursor) {
    batch.push(doc);

    if (batch.length >= batchSize) {
      await targetColl.insertMany(batch, { ordered: false });
      copied += batch.length;
      process.stdout.write(`  copied ${copied}/${total}\r`);
      batch = [];
    }
  }

  // remaining documents
  if (batch.length > 0) {
    await targetColl.insertMany(batch, { ordered: false });
    copied += batch.length;
  }

  console.log(`  ✓ Copied ${copied} documents`);
  return { name: collName, copied, skipped: false };
}

// ---------- Main ----------
async function main() {
  console.log('\n==============================');
  console.log('  MongoDB Collection Copier');
  console.log('==============================\n');

  console.log('Source URI :', maskUri(SOURCE_URI));
  console.log('Target URI :', maskUri(TARGET_URI));
  console.log('');

  // ----- Connect to SOURCE -----
  console.log('Connecting to SOURCE...');
  const sourceClient = new MongoClient(SOURCE_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });

  try {
    await sourceClient.connect();
    console.log('✓ SOURCE connected successfully\n');
  } catch (err) {
    console.error('\n❌ FAILED to connect to SOURCE database');
    console.error('URI used :', maskUri(SOURCE_URI));
    console.error('Error    :', err.message);
    console.error('\nPossible reasons:');
    console.error('  • Wrong username or password');
    console.error('  • Password contains special characters that need URL encoding (@ → %40, # → %23, etc.)');
    console.error('  • Network / IP Access List not allowing your current IP');
    console.error('  • Incorrect cluster address\n');
    process.exit(1);
  }

  // ----- Connect to TARGET -----
  console.log('Connecting to TARGET...');
  const targetClient = new MongoClient(TARGET_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
  });

  try {
    await targetClient.connect();
    console.log('✓ TARGET connected successfully\n');
  } catch (err) {
    console.error('\n❌ FAILED to connect to TARGET database');
    console.error('URI used :', maskUri(TARGET_URI));
    console.error('Error    :', err.message);
    console.error('\nPossible reasons:');
    console.error('  • Wrong username or password');
    console.error('  • Password contains special characters that need URL encoding (@ → %40, # → %23, etc.)');
    console.error('  • The database user does not exist on the target cluster');
    console.error('  • Network / IP Access List not allowing your current IP');
    console.error('  • Incorrect cluster address\n');
    await sourceClient.close().catch(() => {});
    process.exit(1);
  }

  // Extract database names from the URIs
  let sourceDbName, targetDbName;
  try {
    sourceDbName = new URL(SOURCE_URI).pathname.replace(/^\//, '') || 'test';
    targetDbName = new URL(TARGET_URI).pathname.replace(/^\//, '') || 'test';
  } catch {
    sourceDbName = 'test';
    targetDbName = 'test';
  }

  const sourceDb = sourceClient.db(sourceDbName);
  const targetDb = targetClient.db(targetDbName);

  console.log(`Source DB : ${sourceDbName}`);
  console.log(`Target DB : ${targetDbName}`);

  let collectionsToCopy = [];

  if (copyAll) {
    const collInfos = await sourceDb.listCollections().toArray();
    collectionsToCopy = collInfos
      .map(c => c.name)
      .filter(name => !name.startsWith('system.'));
    console.log(`\nWill copy ALL collections (${collectionsToCopy.length}):`);
    console.log('  ' + collectionsToCopy.join(', '));
  } else {
    collectionsToCopy = collectionArg.split(',').map(s => s.trim()).filter(Boolean);
    console.log(`\nWill copy: ${collectionsToCopy.join(', ')}`);
  }

  const results = [];
  for (const collName of collectionsToCopy) {
    try {
      const result = await copyCollection(sourceDb, targetDb, collName);
      results.push(result);
    } catch (err) {
      console.error(`  ✗ Failed on ${collName}:`, err.message);
      results.push({ name: collName, error: err.message });
    }
  }

  // Summary
  console.log('\n────────────────────────────────────────');
  console.log('Copy finished');
  results.forEach(r => {
    if (r.error) {
      console.log(`  ${r.name.padEnd(25)} ERROR: ${r.error}`);
    } else if (r.skipped) {
      console.log(`  ${r.name.padEnd(25)} empty (skipped)`);
    } else {
      console.log(`  ${r.name.padEnd(25)} ${r.copied} documents`);
    }
  });
  console.log('────────────────────────────────────────\n');

  await sourceClient.close();
  await targetClient.close();
  console.log('Connections closed. Done.\n');
}

main().catch(err => {
  console.error('\nFatal unexpected error:', err);
  process.exit(1);
});
