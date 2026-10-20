import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.hourly('sweep cowatch sessions', { minuteUTC: 17 }, internal.cowatch.sweep);
crons.hourly('sweep metadata cache', { minuteUTC: 23 }, internal.metadataBroker.sweep);
crons.hourly('fail stuck jobs', { minuteUTC: 41 }, internal.jobs.failStuck);
export default crons;
