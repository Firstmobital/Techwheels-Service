/**
 * How many active repair cards wait at each step, for the yellow counts on the home page's step tiles.
 * Same cards the user sees in the Repair Tracker (the database decides which). A failed count is left out.
 */
import { supabase } from '../supabase'

export async function countCarsAtSteps(steps: number[]): Promise<Record<number, number>> {
  const out: Record<number, number> = {}
  await Promise.all(
    steps.map(async (step) => {
      const { count, error } = await supabase
        .from('bodyshop_repair_cards')
        .select('id', { count: 'exact', head: true })
        .eq('overall_status', 'active')
        .eq('step', step)
      if (!error && count != null) out[step] = count
    }),
  )
  return out
}
