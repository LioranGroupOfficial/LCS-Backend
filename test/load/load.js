import { makeOptions, readWorkload } from './common.js';
export const options = makeOptions(100, [
  { duration: '1m', target: 10 },
  { duration: '2m', target: 25 },
  { duration: '3m', target: 50 },
  { duration: '3m', target: 100 },
  { duration: '1m', target: 10 },
]);
export default function () { readWorkload(); }
