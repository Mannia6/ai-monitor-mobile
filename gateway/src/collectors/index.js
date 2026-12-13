"use strict";
const limits = require("./limits"), activity = require("./activity"), usage = require("./usage"), work = require("./work");
const projects = require("./projects"), agents = require("./agents"), system = require("./system");

// Pořadí = pořadí sekcí v odpovědi.
function createSections(ctx) {
  return [limits.create(ctx), agents.create(ctx), activity.create(ctx), usage.create(ctx), work.create(ctx), projects.create(ctx), system.create(ctx)];
}
module.exports = { createSections };
