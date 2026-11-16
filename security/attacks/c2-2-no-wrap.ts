// C2.2: no distance that is used can wrap: each axis distance is selected as the larger value minus the
// smaller. The checks live in c2-1-clue-rule.ts, which reads the same published hunts; this entry runs it
// for C2.2 and adds the direction count: a wrapped distance could only show where the dig lies below the
// treasure on an axis, so the sample must hold digs on both sides.
process.argv.push("--c2-2");
await import("./c2-1-clue-rule.js");
