import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors } from '@/constants/colors';
import { supabase } from '@/lib/supabase';
import ProgressRing from '@/components/ProgressRing';

const SODIUM_LIMIT_MG = 2300; // Daily Value for sodium (SRS 3.12)

const EMOJI: Record<string, string> = {
  breakfast: '🥣',
  lunch: '🌯',
  dinner: '🍽️',
  snack: '🍓',
};

type SuggestedMeal = {
  meal_type: string;
  recipe_id: number;
  name: string;
  est_calories: number;
  est_protein_g: number;
};

type Totals = { calories: number; protein: number; sodium: number };

// Local date as YYYY-MM-DD
function toLocalDateString(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getMonday(d: Date): Date {
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return monday;
}

// Which meal to suggest for the current time of day
function mealTypeForNow(now: Date): string {
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes < 10 * 60 + 30) return 'breakfast';
  if (minutes < 15 * 60) return 'lunch';
  if (minutes < 20 * 60) return 'dinner';
  return 'snack';
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function HomeScreen() {
  const [userName, setUserName] = useState('');
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState<number | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [hasPlan, setHasPlan] = useState(false);
  const [targets, setTargets] = useState<{ calories: number | null; protein: number | null }>({
    calories: null,
    protein: null,
  });
  const [totals, setTotals] = useState<Totals>({ calories: 0, protein: 0, sodium: 0 });
  const [suggested, setSuggested] = useState<SuggestedMeal | null>(null);
  const [suggestedLogged, setSuggestedLogged] = useState(false);
  const [logging, setLogging] = useState(false);

  useEffect(() => {
    let active = true;

    const loadUserName = async () => {
      try {
        // Get the currently signed-in user
        const {
          data: { user },
          error: authError,
        } = await supabase.auth.getUser();

        if (authError) throw authError;

        if (!user) {
          if (active) setUserName('');
          return;
        }

        // Get the user's name from their saved profile
        const { data: profile, error: profileError } = await supabase
          .from('users')
          .select('name')
          .eq('auth_id', user.id)
          .maybeSingle();

        if (profileError) throw profileError;

        // Use the saved name, account metadata, or email
        const name =
          profile?.name?.trim() ||
          user.user_metadata?.name ||
          user.email?.split('@')[0] ||
          'there';

        if (active) {
          setUserName(name);
        }
      } catch (error) {
        console.error('Error loading user name:', error);

        if (active) {
          setUserName('there');
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void loadUserName();

    return () => {
      active = false;
    };
  }, []);

    // Load targets, today's suggested meal, and today's logged totals
    const loadDashboard = useCallback(async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;
  
        const { data: profile, error: profileError } = await supabase
          .from('users')
          .select('user_id')
          .eq('auth_id', user.id)
          .maybeSingle();
        if (profileError) throw profileError;
        if (!profile) return;
        setUserId(profile.user_id);
  
        const now = new Date();
        const today = toLocalDateString(now);
        const weekStart = toLocalDateString(getMonday(now));
  
        // This week's newest saved plan holds today's targets and meals
        const { data: plan, error: planError } = await supabase
          .from('meal_plans')
          .select('meal_plan_id, calorie_target, protein_target')
          .eq('start_date', weekStart)
          .order('meal_plan_id', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (planError) throw planError;
  
        setHasPlan(!!plan);
        setTargets({
          calories: plan?.calorie_target ?? null,
          protein: plan?.protein_target != null ? Number(plan.protein_target) : null,
        });
  
        // Pick today's meal for the current time of day
        let meal: SuggestedMeal | null = null;
        if (plan) {
          const { data: rows, error: mealsError } = await supabase
            .from('meals')
            .select('meal_type, recipe_id, recipes(name, est_calories, est_protein_g)')
            .eq('meal_plan_id', plan.meal_plan_id)
            .eq('scheduled_date', today);
          if (mealsError) throw mealsError;
  
          const row: any = (rows ?? []).find((r: any) => r.meal_type === mealTypeForNow(now));
          if (row) {
            meal = {
              meal_type: row.meal_type,
              recipe_id: row.recipe_id,
              name: row.recipes?.name ?? 'Meal',
              est_calories: row.recipes?.est_calories ?? 0,
              est_protein_g: Number(row.recipes?.est_protein_g ?? 0),
            };
          }
        }
        setSuggested(meal);
  
        // Add up today's logged meals
        const { data: logs, error: logsError } = await supabase
          .from('food_logs')
          .select('recipe_id, quantity, recipes(est_calories, est_protein_g, est_sodium_mg)')
          .eq('user_id', profile.user_id)
          .eq('log_date', today);
        if (logsError) throw logsError;
  
        const sum: Totals = { calories: 0, protein: 0, sodium: 0 };
        for (const log of (logs ?? []) as any[]) {
          const qty = Number(log.quantity) || 1;
          const r = log.recipes;
          if (!r) continue; // TODO: include product-based logs once product nutrition columns are confirmed
          sum.calories += (Number(r.est_calories) || 0) * qty;
          sum.protein += (Number(r.est_protein_g) || 0) * qty;
          sum.sodium += (Number(r.est_sodium_mg) || 0) * qty;
        }
        setTotals(sum);
        setSuggestedLogged(!!meal && (logs ?? []).some((l: any) => l.recipe_id === meal!.recipe_id));
      } catch (error) {
        console.error('Error loading home dashboard:', error);
      } finally {
        setDashboardLoading(false);
      }
    }, []);
  
    // Refresh whenever the Home tab comes back into view
    useFocusEffect(
      useCallback(() => {
        void loadDashboard();
      }, [loadDashboard]),
    );
  
    async function logSuggestedMeal() {
      if (!suggested || !userId) return;
      setLogging(true);
      try {
        const now = new Date();
        const { error } = await supabase.from('food_logs').insert({
          user_id: userId,
          recipe_id: suggested.recipe_id,
          log_date: toLocalDateString(now),
          log_time: now.toTimeString().slice(0, 8),
          quantity: 1,
          serving_size: '1 serving',
        });
        if (error) throw error;
        await loadDashboard();
      } catch (error) {
        console.error('Error logging meal:', error);
      } finally {
        setLogging(false);
      }
    }
  
    function focusMessage(): string {
      if (!hasPlan) return 'Generate a meal plan to get started';
      if (totals.sodium > SODIUM_LIMIT_MG) return "Sodium is over today's limit";
      if (targets.protein && totals.protein < targets.protein) {
        return `${Math.round(targets.protein - totals.protein)} g protein remaining`;
      }
      if (targets.calories && totals.calories < targets.calories) {
        return `${Math.round(targets.calories - totals.calories).toLocaleString()} calories remaining`;
      }
      return "You've reached today's targets";
    }

  return (
    <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.title}>
          Daily Nourish
        </Text>

        <Text style={styles.subtitle}>
          {loading
            ? 'Welcome!'
            : userName
              ? `Hello, ${userName}`
              : 'Welcome!'}
        </Text>

        <Text style={styles.description}>
          Fuel your goals, one meal at a time.
        </Text>

        {dashboardLoading ? (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginVertical: 32 }} />
        ) : (
          <>
            {/* Today's Progress */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Today's Progress</Text>
              <View style={styles.rings}>
                <ProgressRing
                  value={totals.calories}
                  target={targets.calories}
                  label="calories"
                  color={colors.primary}
                  trackColor={colors.greenTrack}
                />
                <ProgressRing
                  value={totals.protein}
                  target={targets.protein}
                  unit=" g"
                  label="protein"
                  color={colors.primary}
                  trackColor={colors.greenTrack}
                />
                <ProgressRing
                  value={totals.sodium}
                  target={SODIUM_LIMIT_MG}
                  unit=" mg"
                  label="sodium"
                  color={colors.sodium}
                  trackColor={colors.sodiumTrack}
                />
              </View>
            </View>

            {/* Today's Focus */}
            <Pressable
              style={styles.focus}
              onPress={() => router.push(hasPlan ? '/meal-log' : '/plan')}
              accessibilityRole="button"
            >
              <View style={styles.focusCheck}>
                <Text style={styles.focusCheckText}>✓</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.focusTitle}>Today's Focus</Text>
                <Text style={styles.focusText}>{focusMessage()}</Text>
              </View>
              <Text style={styles.focusLink}>View ›</Text>
            </Pressable>

            {/* Suggested meal */}
            <View style={styles.card}>
              {suggested ? (
                <>
                  <Text style={styles.cardTitle}>Suggested {capitalize(suggested.meal_type)}</Text>
                  <View style={styles.suggestRow}>
                    <Text style={styles.suggestName}>{suggested.name}</Text>
                    <View style={styles.suggestImage}>
                      <Text style={styles.suggestEmoji}>{EMOJI[suggested.meal_type] ?? '🍽️'}</Text>
                    </View>
                  </View>
                  <Text style={styles.suggestMeta}>
                    {suggested.est_calories} calories • {Math.round(suggested.est_protein_g)} g protein
                  </Text>
                  <View style={styles.buttons}>
                    <Pressable
                      style={styles.solidBtn}
                      onPress={() => {
                        // TODO: open Meal Details once that screen exists
                      }}
                    >
                      <Text style={styles.solidText}>View Recipe</Text>
                    </Pressable>
                    <Pressable
                      style={[styles.outlineBtn, (logging || suggestedLogged) && { opacity: 0.6 }]}
                      onPress={logSuggestedMeal}
                      disabled={logging || suggestedLogged}
                    >
                      <Text style={styles.outlineText}>
                        {suggestedLogged ? 'Logged' : logging ? 'Logging…' : 'Log Meal'}
                      </Text>
                    </Pressable>
                  </View>
                </>
              ) : (
                <>
                  <Text style={styles.cardTitle}>Suggested Meal</Text>
                  <Text style={styles.emptyText}>
                    {hasPlan
                      ? 'No meal planned for this time of day.'
                      : 'Generate a weekly plan on the Plan tab to see meal suggestions here.'}
                  </Text>
                </>
              )}
            </View>
          </>
        )}

        <Pressable
          onPress={() => router.push('/FoodSearch')}
          accessibilityRole="button"
          accessibilityLabel="Search foods"
          style={({ pressed }) => [
            styles.searchButton,
            pressed && styles.searchButtonPressed,
          ]}
        >
          <Text style={styles.searchIcon}>🔍</Text>
          <Text style={styles.searchText}>Search foods</Text>
        </Pressable>
        </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  container: {
    flexGrow: 1,
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 40,
  },
  title: {
    fontSize: 32,
    fontWeight: '700',
    color: colors.ink,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 16,
    color: colors.muted,
    marginTop: 10,
    textAlign: 'center',
  },
  description: {
    fontSize: 16,
    color: colors.muted,
    marginTop: 10,
    lineHeight: 24,
    textAlign: 'center',
  },
  searchButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 28,
    alignSelf: 'center',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 24,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  searchButtonPressed: {
    opacity: 0.8,
  },
  searchIcon: {
    fontSize: 16,
  },
  searchText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.muted,
  },
  card: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 20,
    padding: 18,
    marginTop: 16,
  },
  cardTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: colors.ink,
    marginBottom: 12,
  },
  rings: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  focus: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.focusBackground,
    borderRadius: 16,
    padding: 14,
    marginTop: 16,
  },
  focusCheck: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  focusCheckText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  focusTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.ink,
  },
  focusText: {
    fontSize: 14,
    color: colors.muted,
    marginTop: 2,
  },
  focusLink: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.primary,
  },
  suggestRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  suggestName: {
    flex: 1,
    fontSize: 24,
    fontWeight: '700',
    color: colors.ink,
    marginRight: 12,
  },
  suggestImage: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.focusBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  suggestEmoji: {
    fontSize: 36,
  },
  suggestMeta: {
    fontSize: 14,
    color: colors.muted,
    marginTop: 10,
  },
  buttons: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 16,
  },
  solidBtn: {
    flex: 1,
    backgroundColor: colors.primary,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  solidText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  outlineBtn: {
    flex: 1,
    borderWidth: 2,
    borderColor: colors.primary,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  outlineText: {
    color: colors.primary,
    fontWeight: '700',
    fontSize: 15,
  },
  emptyText: {
    fontSize: 14,
    color: colors.muted,
  },
});
