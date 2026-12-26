// Explicit versioned configuration, no database calls or currency rounding.
export function laborCost(hours,rate,policy) {
 if(!policy?.version || !Number.isFinite(hours)||hours<=0 || !Number.isFinite(rate)||rate<0)throw new TypeError('Valid hours, rate and policy required');
 const {laborMinimumHours:min,laborOvertimeAfterHours:ot,laborDoubletimeAfterHours:dt,laborOvertimeMultiplier:om,laborDoubletimeMultiplier:dm}=policy;
 if(![min,ot,dt,om,dm].every(v=>Number.isFinite(v)&&v>0)||min>ot||ot>dt)throw new TypeError('Invalid labor policy');
 const billedHours=Math.max(hours,min);
 const regularHours=Math.min(billedHours,ot),overtimeHours=Math.max(0,Math.min(billedHours,dt)-ot),doubletimeHours=Math.max(0,billedHours-dt);
 const total=rate*(regularHours+overtimeHours*om+doubletimeHours*dm);
 if(!Number.isFinite(total)||total>Number.MAX_SAFE_INTEGER)throw new RangeError('Labor total exceeds supported range');
 return {hours,rate,billedHours,regularHours,overtimeHours,doubletimeHours,total,policyVersion:policy.version};
}
export function balanceDueDate(loadInDate,policy) {
 if(!policy?.version||!Number.isSafeInteger(policy.balanceDaysBeforeLoadIn)||policy.balanceDaysBeforeLoadIn<0)throw new TypeError('Valid payment policy required');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(loadInDate||''))return '';
 const date=new Date(loadInDate+'T00:00:00Z');if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==loadInDate)return '';
 date.setUTCDate(date.getUTCDate()-policy.balanceDaysBeforeLoadIn);return date.toISOString().slice(0,10);
}

// Round half away from zero at the same boundaries as PostgreSQL numeric.
// Parse the decimal that will actually be sent in JSON, including exponents.
function decimal(value) {
 if (!Number.isFinite(value)) throw new RangeError('Enter finite prices and quantities.');
 const [mantissa, exponent='0']=String(value).split('e');
 const scale=(mantissa.split('.')[1]?.length||0)-Number(exponent);
 return [BigInt(mantissa.replace('.',''))*10n**BigInt(Math.max(0,-scale)),10n**BigInt(Math.max(0,scale))];
}
function rounded(n,d) {
 return n<0n ? -rounded(-n,d) : (2n*n+d)/(2n*d);
}
function dollars(cents) {
 if(cents>9007199254740991n || cents< -9007199254740991n)throw new RangeError('Amount outside the supported range.');
 return Number(cents)/100;
}
function centsFor(qty,rate) {
 const [q,qd]=decimal(qty),[r,rd]=decimal(rate);
 return rounded(q*r*100n,qd*rd);
}
export function quoteTotals(lines,taxRate,depositPct) {
 let subtotal=0n,base=0n;
 for(const line of lines) {
   const cents=centsFor(line.qty??1,line.unit_price??0);
   dollars(cents);
   subtotal+=cents;
   if(line.taxable!==false)base+=cents;
 }
 const percent=(amount,value)=>{
   const [n,d]=decimal(value);
   if(n<0n||n>100n*d||n*100n%d!==0n)throw new RangeError('Use percentages from 0 to 100 with at most two decimal places.');
   return rounded(amount*n,100n*d);
 };
 if(base<0n && taxRate>0)throw new RangeError('Check taxable discounts. The taxable amount cannot be negative.');
 const tax=percent(base,taxRate),total=subtotal+tax;
 return {subtotal:dollars(subtotal),taxable:dollars(base),taxAmount:dollars(tax),total:dollars(total),depositAmount:dollars(percent(total,depositPct))};
}
