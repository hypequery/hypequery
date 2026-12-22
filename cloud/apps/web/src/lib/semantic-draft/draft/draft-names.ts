import { randomInt } from "node:crypto";

const ADJECTIVES = [
  "amber",
  "brisk",
  "calm",
  "deft",
  "eager",
  "fuzzy",
  "gentle",
  "happy",
  "jolly",
  "keen",
];

const ANIMALS = [
  "otter",
  "heron",
  "lynx",
  "panda",
  "falcon",
  "gecko",
  "koala",
  "marten",
  "newt",
  "osprey",
];

export const MAX_NAME_ATTEMPTS = 5;

const pick = (words: readonly string[]) => words[randomInt(words.length)];

/** A readable default name, such as `brisk-otter-07`; drafts can be renamed. */
export const generatedDraftName = () =>
  `${pick(ADJECTIVES)}-${pick(ANIMALS)}-${String(randomInt(100)).padStart(2, "0")}`;
