const path = require('path');
const { downloadEasyTier, getPlatformKey } = require('../src/downloader');

async function main() {
  const targetDir = path.join(__dirname, '..', 'bin', getPlatformKey());
  console.log(`Downloading EasyTier into: ${targetDir}`);

  const result = await downloadEasyTier(targetDir, (progress) => {
    if (progress.stage === 'downloading') {
      process.stdout.write(`\r${progress.message}`);
    } else {
      console.log(`\n${progress.message}`);
    }
  });

  console.log('\nExtracted files:');
  for (const file of result.files) {
    console.log(` - ${file}`);
  }
}

main().catch((err) => {
  console.error('\nFailed to download EasyTier:', err.message);
  process.exit(1);
});
