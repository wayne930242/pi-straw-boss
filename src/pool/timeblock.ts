/** All eligibility checks use the caller's clock. At the deadline the block is already over. */
export const timeBlocked = (until: number | undefined, now: number): boolean => until !== undefined && until > now;
/** Ledger date (UTC midnight) or ISO timestamp. Reject rolled-over calendar days. */
export function untilOf(s: unknown): number | undefined {
 if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/.test(s)) return;
 const at=Date.parse(s),day=s.slice(0,10),midnight=Date.parse(day);
 return Number.isFinite(at)&&Number.isFinite(midnight)&&new Date(midnight).toISOString().startsWith(day)?at:undefined;
}
export function untilInput(s:unknown, now:number):number|undefined {
 if(s===undefined)return; const duration=typeof s==='string' && /^(\d+)([smhdw])$/.exec(s);
 const units:Record<string,number>={s:1000,m:60000,h:3600000,d:86400000,w:604800000};
 const at=duration?now+Number(duration[1])*units[duration[2]!]!:untilOf(s);
 if(at===undefined || !Number.isSafeInteger(at) || Math.abs(at)>8.64e15)throw new Error('until needs an ISO date or duration such as 2h');return at;
}
