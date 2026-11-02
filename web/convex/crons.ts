import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.hourly('mark gone cowatch peers', { minuteUTC: 17 }, internal.cowatch.sweep);
crons.daily('expire cowatch sessions and trim their chat', { hourUTC: 3, minuteUTC: 47 }, internal.cowatch.tidy, {});
crons.hourly('sweep metadata cache', { minuteUTC: 23 }, internal.metadataBroker.sweep);
crons.hourly('fail stuck jobs', { minuteUTC: 41 }, internal.jobs.failStuck);
crons.daily('refit the cost estimator', { hourUTC: 4, minuteUTC: 13 }, internal.economy.refit);
crons.hourly('forget day-old sign-in link requests', { minuteUTC: 53 }, internal.signins.sweep, {});
crons.hourly('restore the daily free generations at midnight in New Zealand', { minuteUTC: 0 }, internal.settings.resetDaily);
crons.daily('tidy problem reports', { hourUTC: 5, minuteUTC: 29 }, internal.reports.tidy, {});
export default crons;
