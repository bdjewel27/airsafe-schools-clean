package com.airsafe.schools.ui.viewmodel

import android.app.Application
import android.content.Context
import android.content.res.Configuration
import com.airsafe.schools.R
import com.airsafe.schools.data.model.formatLocalizedPolicyTitle
import com.airsafe.schools.data.model.getLocalizedDecisionAction
import java.util.Locale

interface LocalizedTextProvider {
    fun getString(
        isBengali: Boolean,
        resId: Int,
        vararg formatArgs: Any,
    ): String

    fun getDecisionAction(
        decision: String?,
        isBengali: Boolean,
    ): String

    fun getPolicyTitle(
        rawCitation: String?,
        isBengali: Boolean,
        policyVersion: String? = null,
    ): String
}

class AndroidLocalizedTextProvider(
    private val application: Application,
) : LocalizedTextProvider {
    private fun localizedContext(isBengali: Boolean): Context {
        val locale = Locale(if (isBengali) "bn" else "en")
        val cfg = Configuration(application.resources.configuration).apply { setLocale(locale) }
        return application.createConfigurationContext(cfg)
    }

    override fun getString(
        isBengali: Boolean,
        resId: Int,
        vararg formatArgs: Any,
    ): String {
        val ctx = localizedContext(isBengali)
        return if (formatArgs.isEmpty()) ctx.getString(resId) else ctx.getString(resId, *formatArgs)
    }

    override fun getDecisionAction(
        decision: String?,
        isBengali: Boolean,
    ): String = getLocalizedDecisionAction(decision, isBengali, localizedContext(isBengali))

    override fun getPolicyTitle(
        rawCitation: String?,
        isBengali: Boolean,
        policyVersion: String?,
    ): String =
        formatLocalizedPolicyTitle(
            rawCitation = rawCitation,
            isBengali = isBengali,
            fallbackTitle = getString(isBengali, R.string.policy_title_friendly),
            policyVersion = policyVersion,
        )
}
