import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import DayPicker from '../../components/DayPicker';
import MealCard from '../../components/MealCard';
import { supabase } from '../../lib/supabase';
import { colors, fontSize, fontWeight } from '../../theme/tokens';
import { DayPlan, MealPlan } from '../../types/mealPlan';

// Monday-to-Sunday dates for the current week
function getWeekDates(): Date[] {
  const today = new Date();
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return d;
  });
}

// Local date as YYYY-MM-DD (toISOString would use UTC and can shift the day)
function toLocalDateString(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const MEAL_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'];

// Turn saved meals rows into the same shape the function returns
function rowsToPlan(rows: any[], startDate: string): MealPlan {
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const days: DayPlan[] = [];
  for (const row of rows) {
    const day = Math.round((Date.parse(`${row.scheduled_date}T00:00:00Z`) - start) / 86400000) + 1;
    let dayPlan = days.find((d) => d.day === day);
    if (!dayPlan) {
      dayPlan = { day, meals: [] };
      days.push(dayPlan);
    }
    const r = row.recipes ?? {};
    dayPlan.meals.push({
      meal_type: row.meal_type,
      name: r.name ?? 'Meal',
      ingredients: r.ingredients_list ?? [],
      instructions: r.instructions ? String(r.instructions).split('\n') : [],
      est_calories: r.est_calories ?? 0,
      est_protein_g: Number(r.est_protein_g ?? 0),
      est_sodium_mg: Number(r.est_sodium_mg ?? 0),
    });
  }
  for (const d of days) {
    d.meals.sort((a, b) => MEAL_ORDER.indexOf(a.meal_type) - MEAL_ORDER.indexOf(b.meal_type));
  }
  return { days };
}

export default function PlanScreen() {
  const dates = useMemo(getWeekDates, []);
  const [selected, setSelected] = useState((new Date().getDay() + 6) % 7); // opens on today
  const [plan, setPlan] = useState<MealPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generatePlan() {
    setLoading(true);
    setError(null);
    try {
      const startDate = toLocalDateString(dates[0]);
      const { data, error } = await supabase.functions.invoke('generate-meal-plan', {
        body: { days: 7, start_date: startDate },
      });
      if (error) throw error;
      console.log(JSON.stringify(data, null, 2)); // temporary, for testing
      setPlan((data as { plan: MealPlan }).plan);
    } catch (e: any) {
      const details = await e?.context?.json?.().catch(() => null);
      console.log('generate-meal-plan failed:', e?.message, details);
      setError('Could not generate a plan. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  // Load this week's saved plan, if there is one
  async function loadSavedPlan() {
    setLoading(true);
    setError(null);
    try {
      const weekStart = toLocalDateString(dates[0]);
      const { data: saved, error: planErr } = await supabase
        .from('meal_plans')
        .select('meal_plan_id, start_date')
        .eq('start_date', weekStart)
        .order('meal_plan_id', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (planErr) throw planErr;
      if (!saved) return; // nothing saved for this week yet

      const { data: rows, error: mealsErr } = await supabase
        .from('meals')
        .select('scheduled_date, meal_type, recipes(name, ingredients_list, instructions, est_calories, est_protein_g, est_sodium_mg)')
        .eq('meal_plan_id', saved.meal_plan_id);
      if (mealsErr) throw mealsErr;

      setPlan(rowsToPlan(rows ?? [], saved.start_date));
    } catch (e) {
      console.log('loading saved plan failed:', e);
      setError('Could not load your saved plan.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSavedPlan();
  }, []);

  const meals = plan?.days?.find((d) => d.day === selected + 1)?.meals ?? [];

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Weekly Meal Plan</Text>
        <Text style={styles.subtitle}>Balanced meals for a healthier you.</Text>

        <DayPicker dates={dates} selected={selected} onSelect={setSelected} />

        {loading && (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginVertical: 40 }} />
        )}

        {error && !loading && <Text style={styles.error}>{error}</Text>}

        {!loading && !error && meals.length === 0 && (
          <Text style={styles.empty}>
            {plan ? 'No meals planned for this day.' : 'Tap below to generate your first plan.'}
          </Text>
        )}

        {!loading &&
          meals.map((meal, i) => (
            <MealCard
              key={i}
              meal={meal}
              onPress={() => {
                // TODO: open Meal Details (owned by another task)
              }}
            />
          ))}

        <Pressable
          style={[styles.button, loading && { opacity: 0.6 }]}
          onPress={generatePlan}
          disabled={loading}
        >
          <Text style={styles.buttonText}>
            {loading ? 'Generating…' : 'Generate New Plan'}
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: 20, paddingBottom: 40 },
  title: { fontSize: fontSize.xxl, fontWeight: fontWeight.bold, color: colors.heading },
  subtitle: { fontSize: fontSize.md, color: colors.text, marginTop: 4, marginBottom: 16 },
  empty: { textAlign: 'center', color: colors.textMuted, marginVertical: 40 },
  error: { textAlign: 'center', color: colors.warning, marginVertical: 20 },
  button: {
    backgroundColor: colors.primary,
    borderRadius: 16,
    paddingVertical: 18,
    alignItems: 'center',
    marginTop: 8,
  },
  buttonText: { color: colors.onPrimary, fontSize: fontSize.md, fontWeight: fontWeight.bold },
});