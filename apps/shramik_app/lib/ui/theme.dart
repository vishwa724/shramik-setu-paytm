import 'package:flutter/material.dart';

/// Colours carried over from the concept paper, so the application and the
/// submission look like the same thing.
const kIndigo = Color(0xFF1B2A4A);
const kMarigold = Color(0xFFE8A33D);
const kTeal = Color(0xFF2C6E63);
const kBrick = Color(0xFFA63D2F);
const kPaper = Color(0xFFF7F5F1);

/// Deliberately large touch targets and type.
///
/// The user is outdoors at 7am, in sunlight, often with dusty hands, on a
/// screen that may be cracked. Default Material sizing is designed for none
/// of that.
final ThemeData shramikTheme = ThemeData(
  useMaterial3: true,
  colorScheme: ColorScheme.fromSeed(seedColor: kIndigo, primary: kIndigo),
  scaffoldBackgroundColor: kPaper,
  appBarTheme: const AppBarTheme(
    backgroundColor: kIndigo,
    foregroundColor: Colors.white,
    elevation: 0,
  ),
  textTheme: const TextTheme(
    titleLarge: TextStyle(fontSize: 22, fontWeight: FontWeight.w700),
    titleMedium: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
    bodyLarge: TextStyle(fontSize: 16),
    bodyMedium: TextStyle(fontSize: 14.5),
  ),
  filledButtonTheme: FilledButtonThemeData(
    style: FilledButton.styleFrom(
      minimumSize: const Size.fromHeight(52),
      textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
    ),
  ),
);
