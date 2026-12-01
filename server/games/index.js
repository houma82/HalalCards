'use strict';
// Every game the multiplayer server offers. A new game needs only its module here and its page wired up.
module.exports = {
  tarneeb: require('./tarneeb.js'),
  400: require('./400.js'),
  leekha: require('./leekha.js'),
  trex: require('./trex.js'),
};
