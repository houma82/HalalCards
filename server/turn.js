'use strict';
// Each player sees the table turned so they sit at seat 0. p is the receiver's engine seat.
const seat = (s, p) => (s < 0 ? s : (s - p + 4) % 4);
const unseat = (t, p) => (t + p) % 4;
const seats = (arr, p) => [0, 1, 2, 3].map(i => arr[(i + p) % 4]);
const teams = (arr, p) => [arr[p % 2], arr[(p + 1) % 2]];
const team = (t, p) => (t < 0 ? t : (t + p) % 2);
module.exports = { seat, unseat, seats, teams, team };
