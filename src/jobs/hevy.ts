import { db } from "../db";
import { fetchWorkouts } from "../hevy/sync";
import { saveWorkouts } from "../hevy/store";
import { registerJob } from "../runner";

// Refreshes the copy of Gurveer's Hevy workouts: every 3 hours from 06:00 to 21:00 Sydney (so the nightly journal has today's).
export const HEVY_JOB = "hevy-sync";

export function registerHevy(): void {
  registerJob(
    HEVY_JOB,
    "0 6-21/3 * * *",
    async ({ log }) => {
      const workouts = await fetchWorkouts();
      saveWorkouts(db, workouts, new Date());
      log(`saved ${workouts.length} workout${workouts.length === 1 ? "" : "s"} from Hevy`);
    },
    { timezone: "Australia/Sydney" },
  );
}
