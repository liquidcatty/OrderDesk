// Pure functions shared by the n8n Code nodes and the local simulator.
export function normalize(input) {
  const fail = error => ({error, status:422})
  const id = /^[A-Z0-9][A-Z0-9-]{0,39}$/
  const valid = value => typeof value === 'string' && id.test(value)
  if (!valid(input?.po) || !valid(input.customer) || input.currency !== 'PLN')
    return fail('Expected customer, po and PLN')
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 50)
    return fail('Expected 1–50 lines')
  const seen = new Set()
  const lines = []
  for (const row of input.lines) {
    if (!valid(row?.sku) || seen.has(row.sku)) return fail('Invalid or duplicate SKU')
    seen.add(row.sku)
    const {sku,qty,price} = row
    if (!Number.isInteger(qty) || qty < 1 || qty > 10000 ||
        !Number.isInteger(price) || price < 1 || price > 100000000)
      return fail('Invalid quantity or unit price in minor currency units')
    lines.push({sku,qty,price})
  }
  lines.sort((a,b) => a.sku.localeCompare(b.sku))
  return {customer:input.customer, po:input.po, currency:'PLN', lines}
}

export function classify(quote) {
  const {order,stock,limit} = quote
  const reasons = []
  let total = 0
  for (const line of order.lines) {
    const product = stock.find(p => p.sku === line.sku)
    if (!product) return {error:'Unknown SKU '+line.sku,status:422}
    if (product.qty < line.qty) reasons.push('STOCK:'+line.sku)
    if (product.price !== line.price) reasons.push('PRICE:'+line.sku)
    total += line.price * line.qty
  }
  if (total > limit) reasons.push('LIMIT')
  return {order,total,reasons,route:reasons.length ? 'review' : 'reserve'}
}

export function delivery(job, result) {
  if (result?.reference === 'ERP-'+job.id) return {id:job.id,lease:job.lease,action:'sent',reference:result.reference}
  const retry = job.attempts < 3 && (result?.transient === true || !!result?.error)
  return {id:job.id,lease:job.lease,action:retry ? 'retry' : 'dead'}
}
