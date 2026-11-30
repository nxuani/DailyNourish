import { supabase } from '../lib/supabase';
import type { Food, MealType } from './meal-log-store';

// Rows exactly as stored in Supabase.
type FoodLogRow = {
  food_log_id: number;
  meal_type: MealType;
  food_name: string;
  quantity: number | null; // servings
  serving_size: string | null; // "1 cup"
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
  external_food_id: string | null;
};

export type LoadedDay = {
  foods: Record<MealType, Food[]>;
  notes: Record<MealType, string>;
};

let cachedUserId: { authId: string; userId: number } | null = null;

/** The app's integer users.user_id for whoever is signed in. */
export async function getCurrentUserId(): Promise<number> {
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) throw new Error('Not signed in');
  if (cachedUserId?.authId === auth.user.id) return cachedUserId.userId;

  const { data, error } = await supabase
    .from('users')
    .select('user_id')
    .eq('auth_id', auth.user.id)
    .single();
  if (error || !data) throw new Error('No profile row for this account yet');
  cachedUserId = { authId: auth.user.id, userId: data.user_id };
  return data.user_id;
}

export function clearUserCache() {
  cachedUserId = null;
}

const isDbId = (id: string) => /^\d+$/.test(id);

function toFood(r: FoodLogRow): Food {
  return {
    id: String(r.food_log_id),
    name: r.food_name,
    amount: r.serving_size ?? '',
    servings: Number(r.quantity ?? 1),
    calories: Number(r.calories ?? 0),
    protein: Number(r.protein ?? 0),
    carbs: Number(r.carbs ?? 0),
    fat: Number(r.fat ?? 0),
  };
}

function toRow(userId: number, dateKey: string, mealType: MealType, f: Food) {
  return {
    user_id: userId,
    log_date: dateKey,
    meal_type: mealType,
    food_name: f.name,
    serving_size: f.amount,
    quantity: f.servings,
    calories: f.calories,
    protein: f.protein,
    carbs: f.carbs,
    fat: f.fat,
  };
}

/** RETRIEVE: everything logged on one day. */
export async function fetchDay(dateKey: string): Promise<LoadedDay> {
  const userId = await getCurrentUserId();
  const [foodsRes, notesRes] = await Promise.all([
    supabase
      .from('food_logs')
      .select('*')
      .eq('user_id', userId)
      .eq('log_date', dateKey)
      .order('food_log_id'),
    supabase
      .from('meal_notes')
      .select('meal_type, notes')
      .eq('user_id', userId)
      .eq('log_date', dateKey),
  ]);
  if (foodsRes.error) throw foodsRes.error;
  if (notesRes.error) throw notesRes.error;

  const foods: LoadedDay['foods'] = { breakfast: [], lunch: [], dinner: [], snack: [] };
  const notes: LoadedDay['notes'] = { breakfast: '', lunch: '', dinner: '', snack: '' };
  (foodsRes.data as FoodLogRow[]).forEach((r) => foods[r.meal_type].push(toFood(r)));
  (notesRes.data ?? []).forEach((n: { meal_type: MealType; notes: string }) => {
    notes[n.meal_type] = n.notes;
  });
  return { foods, notes };
}

/**
 * SAVE / EDIT / DELETE for one meal, in one call.
 *  - foods with a numeric id already exist  -> UPDATE
 *  - foods with a temporary id are new      -> INSERT
 *  - saved foods no longer in the list      -> DELETE
 */
export async function persistMeal(
  dateKey: string,
  mealType: MealType,
  foods: Food[],
  notes: string
): Promise<void> {
  const userId = await getCurrentUserId();

  const { data: existing, error: readErr } = await supabase
    .from('food_logs')
    .select('food_log_id')
    .eq('user_id', userId)
    .eq('log_date', dateKey)
    .eq('meal_type', mealType);
  if (readErr) throw readErr;

  const keepIds = new Set(foods.filter((f) => isDbId(f.id)).map((f) => Number(f.id)));
  const toDelete = (existing ?? [])
    .map((r) => r.food_log_id as number)
    .filter((id) => !keepIds.has(id));

  if (toDelete.length) {
    const { error } = await supabase
      .from('food_logs')
      .delete()
      .eq('user_id', userId)
      .in('food_log_id', toDelete);
    if (error) throw error;
  }

  const toUpdate = foods.filter((f) => isDbId(f.id));
  for (const f of toUpdate) {
    const { error } = await supabase
      .from('food_logs')
      .update(toRow(userId, dateKey, mealType, f))
      .eq('food_log_id', Number(f.id))
      .eq('user_id', userId);
    if (error) throw error;
  }

  const toInsert = foods.filter((f) => !isDbId(f.id));
  if (toInsert.length) {
    const { error } = await supabase
      .from('food_logs')
      .insert(toInsert.map((f) => toRow(userId, dateKey, mealType, f)));
    if (error) throw error;
  }

  // Notes: upsert, or remove the row when empty.
  if (notes.trim()) {
    const { error } = await supabase
      .from('meal_notes')
      .upsert(
        { user_id: userId, log_date: dateKey, meal_type: mealType, notes },
        { onConflict: 'user_id,log_date,meal_type' }
      );
    if (error) throw error;
  } else {
    const { error } = await supabase
      .from('meal_notes')
      .delete()
      .eq('user_id', userId)
      .eq('log_date', dateKey)
      .eq('meal_type', mealType);
    if (error) throw error;
  }
}
