/**
 * Merges namespace parts into one object by copying property descriptors. Object spread would call each getter once
 * and freeze its value, so `window.activeTextEditor` would never change.
 */
export function mergeLive<T extends object[]>(...parts: T): UnionToIntersection<T[number]> {
    const merged = {};
    for (const part of parts) Object.defineProperties(merged, Object.getOwnPropertyDescriptors(part));
    // defineProperties keeps the parts' members but TypeScript cannot follow it, so the merged type is stated here.
    return merged as UnionToIntersection<T[number]>;
}

type UnionToIntersection<U> = (U extends unknown ? (value: U) => void : never) extends (value: infer I) => void ? I : never;
