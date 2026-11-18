/**
 * migrate-users-to-full-schema.js
 *
 * Migrates every User document so it contains the full current schema:
 * - Any field that already has a value is preserved.
 * - Any missing field is filled with the schema default.
 * - Password is never re-hashed.
 * - balance / account_bal stay in sync.
 * - Verification fields stay consistent.
 *
 * Usage:
 *   node scripts/migrate-users-to-full-schema.js
 *
 * Safe to run multiple times (idempotent).
 */

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const path = require('path');

// Load the real User model so we stay in sync with the application schema
const User = require(path.join(__dirname, '..', 'models', 'user.model'));

// Explicit defaults that match user.model.js (used as a safety net)
const SCHEMA_DEFAULTS = {
  phone: 'Not provided',
  gender: 'Others',
  country: 'Not specified',
  currency_code: '$',
  account: ['Forex Trading'],
  role: 'CLIENT',
  balance: 0,
  account_bal: 0,
  frozen_bal: 0,
  profit: 0,
  roi: 0,
  bonus: 0,
  ref_bonus: 0,
  signal_strength: 0,
  signal_strength_score: 0,
  signal_strength_enabled: false,
  trade_prog: 0,
  trading_progress_score: 0,
  trading_progress_enabled: false,
  win_rate: 0,
  trade_mode: 'on',
  wallet_connect_status: 'on',
  connectWallet: true,
  status: 'active',
  isVerified: false,
  verificationStatus: 'not_verified',
  account_verify: 'Not Verified',
  verificationBannerDismissed: false,
  dashboard_banner_message: '',
  dashboard_banner_type: 'warning',
  dashboard_banner_enabled: false,
  code1_enabled: false,
  code1_label: 'Broker Commission Fee Code',
  code1: '',
  code2_enabled: false,
  code2_label: 'Anti-Theft Security Code',
  code2: '',
  code3_enabled: false,
  code3_label: 'IMF Code',
  code3: '',
  code4_enabled: false,
  code4_label: 'Cost of Transfer Code',
  code4: '',
  code5_enabled: false,
  code5_label: 'Taxation Code',
  code5: '',
  image: '',
  address: '',
  state: '',
  zip_code: '',
  pushSubscription: null,
  pushSubscriptions: [],
  ref_link: '',
};

function isEmpty(value) {
  return value === undefined || value === null;
}

function applyDefaults(doc) {
  const updates = {};
  let changed = false;

  for (const [key, defaultValue] of Object.entries(SCHEMA_DEFAULTS)) {
    // Preserve any existing non-null/undefined value
    if (isEmpty(doc[key])) {
      updates[key] = defaultValue;
      changed = true;
    }
  }

  // Special handling for account array – ensure it is a non-empty valid array
  if (!Array.isArray(doc.account) || doc.account.length === 0) {
    updates.account = SCHEMA_DEFAULTS.account;
    changed = true;
  }

  // Keep balance & account_bal in sync (prefer the larger of the two existing values)
  const bal = Number(doc.balance);
  const accBal = Number(doc.account_bal);
  if (!Number.isNaN(bal) || !Number.isNaN(accBal)) {
    const synced = Math.max(
      Number.isNaN(bal) ? 0 : Math.max(0, bal),
      Number.isNaN(accBal) ? 0 : Math.max(0, accBal)
    );
    if (doc.balance !== synced) {
      updates.balance = synced;
      changed = true;
    }
    if (doc.account_bal !== synced) {
      updates.account_bal = synced;
      changed = true;
    }
  }

  // Keep verification fields consistent
  const verified =
    doc.isVerified === true ||
    doc.verificationStatus === 'verified' ||
    doc.account_verify === 'Verified';

  if (verified) {
    if (doc.isVerified !== true) {
      updates.isVerified = true;
      changed = true;
    }
    if (doc.verificationStatus !== 'verified') {
      updates.verificationStatus = 'verified';
      changed = true;
    }
    if (doc.account_verify !== 'Verified') {
      updates.account_verify = 'Verified';
      changed = true;
    }
  } else if (doc.verificationStatus === 'pending' && doc.account_verify !== 'Pending') {
    updates.account_verify = 'Pending';
    changed = true;
  }

  return { updates, changed };
}

async function migrate() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is not set in .env');
    process.exit(1);
  }

  console.log('Connecting to MongoDB...');
  await mongoose.connect(uri, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
    useCreateIndex: true,
    useFindAndModify: false,
  });
  console.log('Connected.\n');

  const total = await User.countDocuments({});
  console.log(`Found ${total} user(s). Starting migration...\n`);

  let processed = 0;
  let updated = 0;
  let skipped = 0;
  let errors = 0;

  // Stream users to keep memory low
  const cursor = User.find({}).select('+password').cursor();

  for await (const user of cursor) {
    processed += 1;
    try {
      const plain = user.toObject({ getters: false, virtuals: false });
      const { updates, changed } = applyDefaults(plain);

      if (!changed) {
        skipped += 1;
        if (processed % 50 === 0) {
          process.stdout.write(`  processed ${processed}/${total} (updated: ${updated}, skipped: ${skipped})\r`);
        }
        continue;
      }

      // Use updateOne so we never trigger the pre-save password hasher
      await User.updateOne({ _id: user._id }, { $set: updates });
      updated += 1;

      if (processed % 20 === 0 || processed === total) {
        process.stdout.write(`  processed ${processed}/${total} (updated: ${updated}, skipped: ${skipped})\r`);
      }
    } catch (err) {
      errors += 1;
      console.error(`\n  Error on user ${user._id} (${user.email || user.username}):`, err.message);
    }
  }

  console.log('\n');
  console.log('────────────────────────────────────────');
  console.log('Migration finished');
  console.log(`  Total users   : ${total}`);
  console.log(`  Processed     : ${processed}`);
  console.log(`  Updated       : ${updated}`);
  console.log(`  Already OK    : ${skipped}`);
  console.log(`  Errors        : ${errors}`);
  console.log('────────────────────────────────────────');

  if (errors === 0) {
    console.log('All users migrated successfully.');
  } else {
    console.log('Completed with some errors – review the log above.');
  }

  await mongoose.disconnect();
  process.exit(errors > 0 ? 1 : 0);
}

migrate().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
