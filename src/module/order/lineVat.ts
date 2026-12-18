interface VatLineInput {
  id?: string;
  refOrderLineId?: string | null;
  productId?: string | null;
  unitId?: string | null;
  quantity?: number;
  unitPrice?: number;
  taxRate?: number;
}

// Các trường tiền, số lượng và phần trăm trong order_lines có 2 chữ số thập phân.
// Nhân/chia bằng số nguyên để phân bổ và làm tròn giống nhau khi mở lại hóa đơn.
const hundredths = (value = 0) => {
  const [mantissa, exponent = "0"] = String(value || 0).split("e");
  return BigInt(Math.round(Number(`${mantissa}e${Number(exponent) + 2}`)));
};
const roundDivide = (amount: bigint, divisor: bigint) => (amount + divisor / 2n) / divisor;
const fromCents = (amount: bigint) => Number(amount) / 100;

export const calculateLineVat = (
  lines: VatLineInput[],
  discountType?: string,
  discountValue?: number | null,
) => {
  const gross = lines.map(line => roundDivide(hundredths(line.quantity) * hundredths(line.unitPrice), 100n));
  const grossCents = gross.reduce((sum, amount) => sum + amount, 0n);
  const discount = hundredths(Math.max(0, Number(discountValue || 0)));
  const requested = discountType === "percent" ? roundDivide(grossCents * discount, 10000n) : discount;
  const discountCents = requested > grossCents ? grossCents : requested;
  const products = gross.map(value => value * discountCents);
  const allocated = products.map(value => grossCents ? value / grossCents : 0n);

  // Phần dư đi theo tỷ trọng còn thiếu lớn nhất. Ưu tiên dữ liệu dòng ổn định qua các lần lưu.
  const remainder = discountCents - allocated.reduce((sum, amount) => sum + amount, 0n);
  const ranked = products.map((value, index) => ({
    index,
    fraction: grossCents ? value % grossCents : 0n,
    key: [
      lines[index].refOrderLineId,
      lines[index].productId,
      lines[index].unitId,
      lines[index].taxRate,
      lines[index].unitPrice,
      lines[index].quantity,
      lines[index].id,
    ].join(":"),
  })).sort((a, b) => Number(b.fraction - a.fraction) || a.key.localeCompare(b.key));
  for (const { index } of ranked.slice(0, Number(remainder))) allocated[index]++;

  let totalTaxCents = 0n;
  const amounts = lines.map((line, index) => {
    const netCents = gross[index] - allocated[index];
    const taxCents = roundDivide(netCents * hundredths(line.taxRate), 10000n);
    totalTaxCents += taxCents;
    return {
      subTotal: fromCents(gross[index]),
      discountAmount: fromCents(allocated[index]),
      taxAmount: fromCents(taxCents),
      totalAmount: fromCents(netCents + taxCents),
    };
  });
  return {
    amounts,
    grossAmount: fromCents(grossCents),
    discountAmount: fromCents(discountCents),
    netAmount: fromCents(grossCents - discountCents),
    taxAmount: fromCents(totalTaxCents),
    totalAmount: fromCents(grossCents - discountCents + totalTaxCents),
  };
};
