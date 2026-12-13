"use strict";
// Minimální validátor podmnožiny JSON Schema 2020-12 (jen to, co používají naše schémata).
// Bez závislostí. Používá se za běhu (kontrola dat sekce před uložením do cache) i v testech.
const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const isType = (v, t) => (t === "number" ? typeof v === "number" && Number.isFinite(v) : t === "integer" ? Number.isInteger(v) : typeOf(v) === t);

function resolve(root, ref) {
  if (!ref.startsWith("#/")) throw new Error(`Nepodporovaný $ref ${ref}`);
  let node = root;
  for (const part of ref.slice(2).split("/")) node = node?.[part];
  if (!node) throw new Error(`Neznámý $ref ${ref}`);
  return node;
}

function check(root, schema, value, path, errors) {
  if (schema === true || schema === undefined) return;
  if (schema.$ref) check(root, resolve(root, schema.$ref), value, path, errors);
  if ("const" in schema && value !== schema.const) errors.push(`${path}: hodnota musí být ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: hodnota mimo výčet`);
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => isType(value, t))) { errors.push(`${path}: špatný typ (${typeOf(value)})`); return; }
  }
  if (schema.oneOf) {
    const hits = schema.oneOf.filter((s) => { const e = []; check(root, s, value, path, e); return !e.length; }).length;
    if (hits !== 1) errors.push(`${path}: musí odpovídat právě jedné variantě (shod ${hits})`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: pod minimem`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: nad maximem`);
  }
  if (typeof value === "string") {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: příliš dlouhé`);
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: příliš krátké`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: nevyhovuje vzoru`);
    if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) errors.push(`${path}: neplatné datum`);
  }
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: příliš mnoho položek`);
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) errors.push(`${path}: duplicity`);
    if (schema.items) value.forEach((v, i) => check(root, schema.items, v, `${path}[${i}]`, errors));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of schema.required || []) if (!(key in value)) errors.push(`${path}.${key}: chybí`);
    const props = schema.properties || {};
    for (const [key, sub] of Object.entries(props)) if (key in value) check(root, sub, value[key], `${path}.${key}`, errors);
    if (schema.additionalProperties === false) {
      // vlastnosti uvedené u $ref sourozence se berou z odkazovaného schématu
      const allowed = new Set(Object.keys(props));
      if (schema.$ref) Object.keys(resolve(root, schema.$ref).properties || {}).forEach((k) => allowed.add(k));
      for (const key of Object.keys(value)) if (!allowed.has(key)) errors.push(`${path}.${key}: nepovolené pole`);
    }
  }
}

function validate(root, ref, value) {
  const errors = [];
  check(root, ref ? { $ref: ref } : root, value, "$", errors);
  return errors;
}

module.exports = { validate };
