import { expect, it } from "vitest";
import { matching, type SearchEntry } from "./search-dialog";

const entry = (label: string) => ({ id: label, label }) as SearchEntry;

it.each([
	["lodz", "Łódź office"],
	["strasse", "Straße repairs"],
	["ore", "Øre prices"],
	["dakovo", "Đakovo"],
	["istanbul cicek", "Çiçek İstanbul"],
	["ใจดี สมชาย", "สมชาย ใจดี"],
	["团队 北京", "北京 团队"],
])("finds %s", (typed, label) => {
	expect(matching([entry(label), entry("Something else")], typed)).toEqual([entry(label)]);
});
