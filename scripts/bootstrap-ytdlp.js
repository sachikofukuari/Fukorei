const { warmupBinaries } = require('../utils/binaryResolver');

(async () => {
    try {
        await warmupBinaries();
    } catch (err) {
        console.warn(`⚠️ postinstall binary bootstrap skipped: ${err?.message || err}`);
    }
    process.exit(0);
})();
