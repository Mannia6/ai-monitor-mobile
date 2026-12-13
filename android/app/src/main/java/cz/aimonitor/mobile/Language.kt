package cz.aimonitor.mobile

import java.util.Locale

// English by default, Czech on a Czech phone. Follows the system (or per-app) language.
fun isCzech() = Locale.getDefault().language == "cs"

fun tr(en: String, cs: String) = if (isCzech()) cs else en

/** Locale for numbers and dates, matching the language of the texts. */
fun textLocale(): Locale = if (isCzech()) Locale.forLanguageTag("cs-CZ") else Locale.UK
