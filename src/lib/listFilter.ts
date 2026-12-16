// What the sidebar leaves out, if anything: a test on a room. Nothing is
// filtered until something sets it.
import { createSignal } from "solid-js";
import type { RoomSummary } from "./api";

export type RoomFilter = (room: RoomSummary) => boolean;

const [filter, setFilter] = createSignal<RoomFilter | null>(null);

/** The rooms that pass, or `null` when every room is listed. */
export const listFilter = filter;

/** Set the filter, or clear it with `null`. */
export const setListFilter = (next: RoomFilter | null) => void setFilter(() => next);

/** Forget it (when switching account). */
export const resetListFilter = () => setListFilter(null);
