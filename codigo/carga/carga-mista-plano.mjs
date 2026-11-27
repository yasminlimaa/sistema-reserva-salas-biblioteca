// Apenas dados sintéticos. Este módulo também é importado pelo k6.
const profile = (typeof __ENV !== 'undefined' ? __ENV.MIXED_PROFILE : process.env.MIXED_PROFILE) || '30-300';
if (!['30-300', '100-60', '200-60', '300-60'].includes(profile)) throw Error('PERFIL_MISTO_INVALIDO');
export const RATE = Number(profile.split('-')[0]);
export const DURATION = Number(profile.split('-')[1]);
export const TOTAL = RATE * DURATION;
export const WRITES = TOTAL / 20;
const BASE = Date.parse('2088-01-02T00:00:00.000Z');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validatePlan(plan) {
  if (!plan || !Array.isArray(plan.groups) || plan.groups.length !== 3 || !Array.isArray(plan.reads) || plan.reads.length !== 9) throw Error('PLANO_INVALIDO');
  const users = [], rooms = [];
  for (const group of plan.groups) {
    if (!Array.isArray(group.participante_ids) || group.participante_ids.length !== 3 || !Array.isArray(group.rooms) || group.rooms.length !== 3) throw Error('GRUPO_INVALIDO');
    users.push(...group.participante_ids); rooms.push(...group.rooms);
  }
  if (![...users, ...rooms].every(id => typeof id === 'string' && uuid.test(id)) || new Set([...users,...rooms]).size !== 18) throw Error('IDENTIDADES_INVALIDAS');
  if (new Set(plan.reads.map(r => r.sala_id)).size !== 9 || plan.reads.some(r => !rooms.includes(r.sala_id) || r.inicio !== '2088-01-01T00:00:00.000Z' || r.fim !== '2088-01-01T01:00:00.000Z')) throw Error('LEITURAS_INVALIDAS');
  return plan;
}
export function makePlan(fixtures) {
  if (fixtures.length !== 9) throw Error('FIXTURES_INVALIDAS');
  const groups = Array.from({length:3}, (_, i) => ({ participante_ids: fixtures.slice(i*3,i*3+3).map(f => f.userId), rooms: fixtures[i*3].rooms.map(r=>r.id) }));
  const reads = groups.flatMap(g=>g.rooms.map(sala_id=>({sala_id,inicio:'2088-01-01T00:00:00.000Z',fim:'2088-01-01T01:00:00.000Z'})));
  return validatePlan({groups,reads});
}
export function writeCase(plan, index) {
  if (!Number.isInteger(index) || index < 0 || index >= WRITES) throw Error('INDICE_ESCRITA_INVALIDO');
  const group = plan.groups[index % 3];
  const start = BASE + index * 3600000;
  return { sala_id: group.rooms[Math.floor(index/3)%3], inicio: new Date(start).toISOString(), fim: new Date(start+3600000).toISOString(), participante_ids: [...group.participante_ids] };
}
export function operation(plan, iteration) {
  if (!Number.isInteger(iteration) || iteration < 0 || iteration > TOTAL+4) throw Error('ITERACAO_FORA_DO_LIMITE');
  return iteration % 20 === 19 ? { type:'write', body:writeCase(plan,Math.floor(iteration/20)) } : { type:'read', body:plan.reads[iteration%plan.reads.length] };
}
export function readKey(b) { return JSON.stringify([b.sala_id,b.inicio,b.fim]); }
export function writeKey(b) { return JSON.stringify([b.sala_id,b.inicio,b.fim,b.participante_ids]); }
