const userAgent = process.env.npm_config_user_agent || '';
const execPath = process.env.npm_execpath || '';
const isYarn = userAgent.includes('yarn/') || /yarn(?:\.js|\.cmd)?$/i.test(execPath);

if (!isYarn) {
  console.error('This repository is pinned to Yarn. Run `yarn install` instead of npm install.');
  process.exit(1);
}
