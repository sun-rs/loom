/* The launcher can exec only after the supervisor atomically publishes this PID instance. */
const [, , command, ...args] = process.argv;
if (!command || !process.send || !process.execve) process.exit(2);

process.once('disconnect', () => process.exit(1));
process.once('message', message => {
  if (message !== 'go') process.exit(2);
  process.execve!(command, [command, ...args], process.env);
});
