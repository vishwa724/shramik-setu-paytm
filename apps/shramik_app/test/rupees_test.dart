import 'package:flutter_test/flutter_test.dart';

import 'package:shramik_app/ui/worker.dart';

/// Money on the worker's screen.
///
/// The number here is what a worker will hold a supervisor to. If it is off by
/// a factor of a hundred, or grouped like a dollar amount, it is worse than
/// showing nothing.
void main() {
  test('paise become rupees, never floats', () {
    expect(rupees(0), '₹0.00');
    expect(rupees(1), '₹0.01');
    expect(rupees(100), '₹1.00');
    expect(rupees(99), '₹0.99');
    expect(rupees(45050), '₹450.50');
  });

  test('grouping is Indian, not western', () {
    // 1234567 paise = ₹12,345.67 — the last three digits, then pairs.
    expect(rupees(1234567), '₹12,345.67');
    expect(rupees(100000000), '₹10,00,000.00');
    expect(rupees(999900), '₹9,999.00');
    expect(rupees(1000000), '₹10,000.00');
  });

  test('a negative balance is shown as negative, not hidden', () {
    // An over-advanced worker owes money back. Rounding that to zero would
    // be a pleasant lie he finds out about on payday.
    expect(rupees(-25000), '-₹250.00');
  });
}
