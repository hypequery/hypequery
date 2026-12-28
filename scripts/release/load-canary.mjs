import { downloadState } from './utils/canary-state.mjs';
const date = await downloadState(process.argv[2]);
console.log(date ? 'Verified canary from ' + date : 'No baseline. Bootstrap all public packages.');
