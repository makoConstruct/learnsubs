import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.hourly('sweep cowatch sessions', { minuteUTC: 17 }, internal.cowatch.sweep);
crons.hourly('sweep metadata cache', { minuteUTC: 23 }, internal.metadataBroker.sweep);
crons.hourly('fail stuck jobs', { minuteUTC: 41 }, internal.jobs.failStuck);
crons.daily('refit the cost estimator', { hourUTC: 4, minuteUTC: 13 }, internal.economy.refit);
export default crons;
