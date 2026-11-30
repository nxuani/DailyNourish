import { useSyncExternalStore } from 'react';

import { supabase } from '../lib/supabase';
import { clearUserCache, fetchDay, persistMeal } from './meal-log-db';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export const MEAL_TYPES: { key: MealType; label: string }[] = [
  { key: 'breakfast', label: 'Breakfast' },
  { key: 'lunch', label: 'Lunch' },
  { key: 'dinner', label: 'Dinner' },
  { key: 'snack', label: 'Snacks' },
];

export type Macros = {
  calories: number;
  protein: number; // grams
  carbs: number; // grams
  fat: number; // grams
};

// Nutrition values are stored PER 1 SERVING. `servings` scales them.
export type Food = Macros & {
  id: string;
  name: string;
  amount: string; // e.g. "1 cup"
  servings: number;
};

export type MealEntry = { foods: Food[]; notes: string };
export type DayLog = Record<MealType, MealEntry>;
type LogState = Record<string, DayLog>; // key = date like "2026-09-14"

// Placeholder daily targets. Replace with the user's real targets from their profile later.
export const DAILY_TARGETS: Macros = { calories: 2000, protein: 120, carbs: 250, fat: 65 };

// ---------------------------------------------------------------------------
// Date helpers (all dates are the user's local calendar date)
// ---------------------------------------------------------------------------
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export function toDateKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function fromDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(key: string, n: number): string {
  const d = fromDateKey(key);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}

export function formatDateLong(key: string): string {
  const d = fromDateKey(key);
  return `${DAY_NAMES[d.getDay()]}, ${MONTH_NAMES[d.getMonth()]} ${d.getDate()}`;
}

// ---------------------------------------------------------------------------
// Math / formatting helpers
// ---------------------------------------------------------------------------
export function fmt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function servingsLabel(n: number): string {
  return `${n} ${n === 1 ? 'serving' : 'servings'}`;
}

/** Nutrition for a food after applying its serving count. */
export function scaled(food: Food): Macros {
  return {
    calories: food.calories * food.servings,
    protein: food.protein * food.servings,
    carbs: food.carbs * food.servings,
    fat: food.fat * food.servings,
  };
}

export function sumFoods(foods: Food[]): Macros {
  return foods.reduce<Macros>(
    (total, food) => {
      const s = scaled(food);
      return {
        calories: total.calories + s.calories,
        protein: total.protein + s.protein,
        carbs: total.carbs + s.carbs,
        fat: total.fat + s.fat,
      };
    },
    { calories: 0, protein: 0, carbs: 0, fat: 0 }
  );
}

export function sumDay(day: DayLog): Macros {
  return sumFoods(MEAL_TYPES.flatMap(({ key }) => day[key].foods));
}

export function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// The store (kept in memory for now)
// ---------------------------------------------------------------------------
function emptyDay(): DayLog {
  return {
    breakfast: { foods: [], notes: '' },
    lunch: { foods: [], notes: '' },
    dinner: { foods: [], notes: '' },
    snack: { foods: [], notes: '' },
  };
}

// Start with an empty meal log for new users.
let state: LogState = {};

const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): LogState {
  return state;
}

/** Use inside a component. Re-renders the component whenever the log changes. */
export function useMealLog(): LogState {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Get one day's log (an empty day if nothing has been logged yet). */
export function getDayLog(log: LogState, dateKey: string): DayLog {
  return log[dateKey] ?? emptyDay();
}

// ---------------------------------------------------------------------------
// Per-user safety: wipe the in-memory log whenever the signed-in user changes,
// then reload the days the screen was showing for the new user.
// `epoch` makes a slow request from the previous user get ignored.
// ---------------------------------------------------------------------------
let epoch = 0;
const openDates = new Set<string>();

supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') return;
  epoch += 1;
  clearUserCache();
  state = {};
  emit();
  if (session) openDates.forEach((d) => loadDay(d));
});

/** Last database error, so a screen can show a message if it wants to. */
export let lastSyncError: string | null = null;

/** LOAD one day from Supabase into the store. Call when a day is opened. */
export async function loadDay(dateKey: string) {
  openDates.add(dateKey);
  const myEpoch = epoch;
  try {
    const { foods, notes } = await fetchDay(dateKey);
    if (myEpoch !== epoch) return; // user changed while loading
    const day = emptyDay();
    MEAL_TYPES.forEach(({ key }) => {
      day[key] = { foods: foods[key], notes: notes[key] };
    });
    state = { ...state, [dateKey]: day };
    lastSyncError = null;
    emit();
  } catch (e) {
    lastSyncError = e instanceof Error ? e.message : String(e);
    console.warn('loadDay failed:', lastSyncError);
  }
}

/**
 * Save the foods and notes for one meal on one day. This one function covers
 * adding, editing and deleting foods: whatever list you pass becomes the meal.
 * The screen updates immediately, then Supabase is written, then the day is
 * reloaded so new rows get their real database ids.
 */
export async function saveMeal(dateKey: string, mealType: MealType, foods: Food[], notes: string) {
  const before = state;
  const myEpoch = epoch;
  const day = getDayLog(state, dateKey);
  state = { ...state, [dateKey]: { ...day, [mealType]: { foods, notes } } };
  emit();
  try {
    await persistMeal(dateKey, mealType, foods, notes);
    await loadDay(dateKey);
  } catch (e) {
    if (myEpoch !== epoch) throw e; // user changed; nothing to roll back
    state = before; // roll back so the screen matches the database
    lastSyncError = e instanceof Error ? e.message : String(e);
    emit();
    console.warn('saveMeal failed:', lastSyncError);
    throw e;
  }
}

/** Delete a single food from a meal. */
export function deleteFood(dateKey: string, mealType: MealType, foodId: string) {
  const meal = getDayLog(state, dateKey)[mealType];
  return saveMeal(dateKey, mealType, meal.foods.filter((f) => f.id !== foodId), meal.notes);
}

/** Add one food to a meal. */
export function addFoodToMeal(dateKey: string, mealType: MealType, food: Food) {
  const meal = getDayLog(state, dateKey)[mealType];
  return saveMeal(dateKey, mealType, [...meal.foods, food], meal.notes);
}