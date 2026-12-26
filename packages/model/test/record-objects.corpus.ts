/**
 * Objects of every kind a record might be handed: plain ones, ones made without a prototype or from
 * another plain object, built-in and class instances, and ones with symbol or hidden keys. What zod
 * kept of each, or the error it threw, was recorded on the parent of the commit that made the
 * builder's record read them as zod's did (AGT-391) in record-objects.cases.json, in this order:
 * each value read by a record of numbers, then by a record whose keys have at least two letters.
 */
class Box {
	ab = 1;
}
class Bare extends null {}
class Lookalike {
	ab = 1;
}
Object.defineProperty(Lookalike.prototype, "isPrototypeOf", { value: () => false });
function made(build: () => object) {
	return build();
}

export const RECORD_OBJECTS: readonly unknown[] = [
	{ ab: 1, cd: 2 },
	{ 10: 1, ab: 2, 2: 3 },
	{ ab: "x" },
	{ a: 1 },
	made(() => {
		const bare = Object.create(null);
		bare.ab = 1;
		return bare;
	}),
	made(() => {
		const child = Object.create({ up: 1 });
		child.ab = 1;
		return child;
	}),
	made(() => Object.create(Object.create(null))),
	made(() => {
		const hidden = { ab: 1 };
		Object.defineProperty(hidden, "cd", { value: "x", enumerable: false });
		return hidden;
	}),
	{ [Symbol("s")]: 1, ab: 1 },
	{ ab: 1, [Symbol("s")]: "x" },
	{ [Symbol("s")]: 1, [Symbol("t")]: 2 },
	{ [Symbol("s")]: 1, a: 1 },
	{ [Symbol("s")]: 1, a: "x", 2: 1 },
	made(() => {
		const hidden = { ab: 1 };
		Object.defineProperty(hidden, Symbol("h"), { value: 1, enumerable: false });
		return hidden;
	}),
	{ ["__proto__"]: 1, ab: 1 },
	JSON.parse('{"__proto__":1,"ab":2}'),
	{ constructor: 5, ab: 1 },
	{ constructor: { prototype: 5 }, ab: 1 },
	{ constructor: () => 1, ab: 1 },
	new Date(0),
	new Map([["ab", 1]]),
	new Set([1]),
	new Box(),
	new Lookalike(),
	/ab/,
	new Error("e"),
	new String("ab"),
	new Number(1),
	Promise.resolve(1),
	new Uint8Array([1]),
	made(() => Object.create(Box.prototype)),
	made(() => Object.setPrototypeOf({ ab: 1 }, Bare.prototype)),
	made(function (this: unknown) {
		// biome-ignore lint/complexity/noArguments: an arguments object is what is being read.
		return arguments;
	}),
	globalThis.Math,
	globalThis.JSON,
	[1],
	() => 1,
	null,
	undefined,
	"ab",
	1,
];
