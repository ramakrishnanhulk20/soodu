// C1.6: the treasure is uniform over all 256 squares and fixed before the first dig. The checks live in
// c1-4-treasure-once.ts, which reads the same start transactions; this entry runs it for C1.6.
process.argv.push("--c1-6");
await import("./c1-4-treasure-once.js");
