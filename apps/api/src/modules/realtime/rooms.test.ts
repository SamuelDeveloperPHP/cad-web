import { describe, expect, it } from 'vitest';
import { MAX_LOCKS_PER_SESSION, PRESENCE_COLORS, RoomRegistry } from './rooms.js';

const join = (registry: RoomRegistry, room: string, sessionId: string, userId = sessionId, canEdit = true) =>
  registry.join(room, { sessionId, userId, email: `${userId}@x.com`, canEdit });

describe('RoomRegistry: presenca', () => {
  it('lista quem ja estava na sala e atribui cores diferentes', () => {
    const registry = new RoomRegistry();
    const a = join(registry, 'r', 'sa', 'ua');
    expect(a.peers).toEqual([]);
    const b = join(registry, 'r', 'sb', 'ub');
    expect(b.peers.map((peer) => peer.sessionId)).toEqual(['sa']);
    expect(b.peer.color).not.toBe(a.peer.color);
    expect(PRESENCE_COLORS).toContain(a.peer.color);
  });

  it('o mesmo usuario mantem a cor em outra aba', () => {
    const registry = new RoomRegistry();
    const first = join(registry, 'r', 's1', 'u1');
    join(registry, 'r', 'sb', 'ub');
    const second = join(registry, 'r', 's2', 'u1');
    expect(second.peer.color).toBe(first.peer.color);
  });

  it('salas sao independentes e somem quando esvaziam', () => {
    const registry = new RoomRegistry();
    join(registry, 'r1', 'a');
    join(registry, 'r2', 'b');
    expect(registry.peersOf('r1')).toHaveLength(1);
    expect(registry.roomCount).toBe(2);
    registry.leave('a');
    expect(registry.roomCount).toBe(1);
    expect(registry.peersOf('r1')).toEqual([]);
  });

  it('nao entra duas vezes e guarda o cursor', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    expect(() => join(registry, 'r', 'a')).toThrow();
    registry.setCursor('a', { x: 1, y: 2, space: null });
    expect(registry.peerOf('a')?.cursor).toEqual({ x: 1, y: 2, space: null });
    expect(registry.setCursor('fantasma', null)).toBeUndefined();
  });

  it('esgota as cores sem repetir enquanto houver menos pessoas que cores', () => {
    const registry = new RoomRegistry();
    const colors = new Set<string>();
    for (let i = 0; i < PRESENCE_COLORS.length; i += 1) {
      colors.add(join(registry, 'r', `s${i}`, `u${i}`).peer.color);
    }
    expect(colors.size).toBe(PRESENCE_COLORS.length);
  });
});

describe('RoomRegistry: bloqueios', () => {
  it('concede a quem pede primeiro e nega aos demais', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    join(registry, 'r', 'b');
    const first = registry.lock('a', ['e1', 'e2'], 'selection');
    expect(first.granted).toEqual(['e1', 'e2']);
    expect(first.changed.map((lock) => lock.id)).toEqual(['e1', 'e2']);

    const second = registry.lock('b', ['e2', 'e3'], 'selection');
    expect(second.granted).toEqual(['e3']);
    expect(second.denied).toHaveLength(1);
    expect(second.denied[0]).toMatchObject({ id: 'e2', owner: { sessionId: 'a', userId: 'a' } });
  });

  it('pedir de novo o proprio bloqueio e idempotente e troca o tipo', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    registry.lock('a', ['e1'], 'selection');
    const again = registry.lock('a', ['e1'], 'selection');
    expect(again.granted).toEqual(['e1']);
    expect(again.changed).toEqual([]);
    const manual = registry.lock('a', ['e1'], 'manual');
    expect(manual.changed).toEqual([{ id: 'e1', sessionId: 'a', userId: 'a', kind: 'manual' }]);
  });

  it('ids repetidos no mesmo pedido contam uma vez', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    expect(registry.lock('a', ['e1', 'e1', 'e1'], 'manual').granted).toEqual(['e1']);
    expect(registry.locksOf('r')).toHaveLength(1);
  });

  it('visualizador nao bloqueia nada', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'v', 'v', false);
    const outcome = registry.lock('v', ['e1'], 'selection');
    expect(outcome.forbidden).toBe(true);
    expect(outcome.granted).toEqual([]);
    expect(registry.locksOf('r')).toEqual([]);
  });

  it('libera so os proprios bloqueios, a menos que seja forcado', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    join(registry, 'r', 'b');
    registry.lock('a', ['e1', 'e2'], 'manual');
    registry.lock('b', ['e3'], 'manual');
    expect(registry.unlock('b', ['e1'], false)).toEqual([]);
    expect(registry.unlock('b', ['e1'], true)).toEqual(['e1']);
    expect(registry.unlock('a', undefined, false)).toEqual(['e2']);
    expect(registry.locksOf('r').map((lock) => lock.id)).toEqual(['e3']);
  });

  it('ao sair libera tudo e devolve os ids', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    join(registry, 'r', 'b');
    registry.lock('a', ['e1', 'e2'], 'selection');
    registry.lock('b', ['e3'], 'selection');
    const left = registry.leave('a');
    expect(left?.released.sort()).toEqual(['e1', 'e2']);
    expect(registry.locksOf('r').map((lock) => lock.id)).toEqual(['e3']);
    // Depois de sair, o outro consegue bloquear o que era do primeiro.
    expect(registry.lock('b', ['e1'], 'selection').granted).toEqual(['e1']);
  });

  it('perder a permissao de edicao libera os bloqueios', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    registry.lock('a', ['e1'], 'manual');
    expect(registry.setCanEdit('a', false)).toEqual(['e1']);
    expect(registry.lock('a', ['e2'], 'manual').forbidden).toBe(true);
    expect(registry.setCanEdit('a', true)).toEqual([]);
    expect(registry.lock('a', ['e2'], 'manual').granted).toEqual(['e2']);
  });

  it('respeita o limite de bloqueios por sessao e o contador se recupera ao liberar', () => {
    const registry = new RoomRegistry();
    join(registry, 'r', 'a');
    const ids = Array.from({ length: MAX_LOCKS_PER_SESSION + 5 }, (_, i) => `e${i}`);
    const outcome = registry.lock('a', ids, 'selection');
    expect(outcome.granted).toHaveLength(MAX_LOCKS_PER_SESSION);
    expect(outcome.limited).toBe(true);
    registry.unlock('a', ['e0', 'e1'], false);
    expect(registry.lock('a', ['novo1', 'novo2'], 'selection').granted).toEqual(['novo1', 'novo2']);
  });

  it('sessao fora de sala nao faz nada', () => {
    const registry = new RoomRegistry();
    expect(registry.lock('x', ['e1'], 'manual').forbidden).toBe(true);
    expect(registry.unlock('x', undefined, true)).toEqual([]);
    expect(registry.leave('x')).toBeNull();
  });
});
