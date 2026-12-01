import { makeOptions, readWorkload } from './common.js';
export const options = makeOptions(100, [
  { duration: '2m', target: 10 },
  { duration: '2m', target: 25 },
  { duration: '2m', target: 50 },
  { duration: '2m', target: 75 },
  { duration: '2m', target: 100 },
]);
export default function () { readWorkload(); }
