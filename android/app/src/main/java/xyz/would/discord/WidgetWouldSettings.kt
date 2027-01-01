package xyz.would.discord

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Code
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Diamond
import androidx.compose.material.icons.rounded.Extension
import androidx.compose.material.icons.rounded.Palette
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Verified
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.discord.R
import com.discord.api.user.DisplayNameStyles
import com.discord.app.AppActivity
import com.discord.app.AppFragment
import com.discord.stores.StoreStream
import com.discord.utilities.uri.UriHandler
import com.discord.utilities.user.UserUtils.displayName
import com.discord.widgets.settings.SettingsNavigation
import com.discord.widgets.settings.WidgetSettingsPlugins
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class WidgetWouldSettings : AppFragment() {
    override fun onCreateView(
        inflater: LayoutInflater,
        container: ViewGroup?,
        savedInstanceState: Bundle?,
    ): View = ComposeView(requireContext()).apply {
        setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
        setContent {
            val state by WouldPreferences.state.collectAsState()
            WouldExpressiveTheme(accentInt = state.accentColor) {
                WouldModSettingsScreen(
                    state = state,
                    appActivity = activity as? AppActivity,
                    onBack = { parentFragmentManager.popBackStack() },
                    onOpenNativePlugins = { SettingsNavigation.push(this@WidgetWouldSettings, WidgetSettingsPlugins()) },
                )
            }
        }
    }
}

private enum class WouldTab(val label: String) {
    THEMES("Темы и иконка"),
    PROFILE("Профиль Nitro"),
    BADGES("Значки"),
    NETWORK("Сеть РФ"),
    PLUGINS("Плагины"),
}

private val ACCENT_SWATCHES = listOf(
    0xFFF23044.toInt(),
    0xFFB91326.toInt(),
    0xFFFF3C9E.toInt(),
    0xFF19E3FF.toInt(),
    0xFFFFD54A.toInt(),
    0xFF8DD1B0.toInt(),
    0xFFD0BCFF.toInt(),
    0xFF5865F2.toInt(),
)

private val FONT_OPTIONS = listOf(
    DisplayNameStyles.FONT_DEFAULT to "Обычный",
    DisplayNameStyles.FONT_ORBITRON to "Orbitron",
    DisplayNameStyles.FONT_PIXELIFY to "Pixelify",
    DisplayNameStyles.FONT_PLAYPEN_SANS to "Handwritten",
    DisplayNameStyles.FONT_BANGERS to "Poster",
    DisplayNameStyles.FONT_ZILLA_SLAB to "Slab",
    DisplayNameStyles.FONT_NEW_ROCKER to "Rock",
    DisplayNameStyles.FONT_PRICEDOWN to "Pricedown",
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun WouldModSettingsScreen(
    state: WouldSettingsState,
    appActivity: AppActivity?,
    onBack: () -> Unit,
    onOpenNativePlugins: () -> Unit,
) {
    var activeTab by remember { mutableStateOf(WouldTab.THEMES) }
    val ctx = LocalContext.current
    val me = remember { runCatching { StoreStream.getUsers().getMe() }.getOrNull() }

    Scaffold(
        containerColor = WouldColors.DarkBackground,
        topBar = {
            TopAppBar(
                modifier = Modifier.statusBarsPadding(),
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = WouldColors.DarkBackground,
                    titleContentColor = WouldColors.TextPrimary,
                    navigationIconContentColor = WouldColors.TextPrimary,
                ),
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Назад")
                    }
                },
                title = {
                    Column {
                        Text("Would Discord", fontWeight = FontWeight.ExtraBold, fontSize = 19.sp)
                        Text(
                            "Material 3 Expressive Mod",
                            fontSize = 11.sp,
                            color = Color(state.accentColor),
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                WouldTab.entries.forEach { tab ->
                    val selected = tab == activeTab
                    FilterChip(
                        selected = selected,
                        onClick = { activeTab = tab },
                        shape = RoundedCornerShape(50),
                        label = {
                            Text(
                                tab.label,
                                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                            )
                        },
                        leadingIcon = {
                            Icon(
                                imageVector = when (tab) {
                                    WouldTab.THEMES -> Icons.Rounded.Palette
                                    WouldTab.PROFILE -> Icons.Rounded.Person
                                    WouldTab.BADGES -> Icons.Rounded.Verified
                                    WouldTab.NETWORK -> Icons.Rounded.Shield
                                    WouldTab.PLUGINS -> Icons.Rounded.Extension
                                },
                                contentDescription = null,
                                modifier = Modifier.size(16.dp),
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = Color(state.accentColor),
                            selectedLabelColor = Color.White,
                            selectedLeadingIconColor = Color.White,
                            containerColor = WouldColors.SurfaceContainer,
                            labelColor = WouldColors.TextMuted,
                        ),
                        border = null,
                    )
                }
            }

            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 16.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                item { Spacer(Modifier.height(2.dp)) }
                when (activeTab) {
                    WouldTab.THEMES -> item { ThemesAndIconsSection(state, appActivity) }
                    WouldTab.PROFILE -> item { ProfileNitroSection(state, me?.displayName ?: me?.username ?: "Would User", me?.id ?: 0L) }
                    WouldTab.BADGES -> item { BadgesSection(state, me?.id) }
                    WouldTab.NETWORK -> item { NetworkSection() }
                    WouldTab.PLUGINS -> item { PluginsSection(state, onOpenNativePlugins) }
                }
                item { Spacer(Modifier.height(28.dp)) }
            }
        }
    }
}

@Composable
private fun ExpressiveCard(
    title: String,
    subtitle: String? = null,
    content: @Composable () -> Unit,
) {
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = WouldColors.SurfaceContainer,
        border = BorderStroke(1.dp, WouldColors.OutlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Column {
                Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = WouldColors.TextPrimary)
                if (subtitle != null) {
                    Spacer(Modifier.height(2.dp))
                    Text(subtitle, style = MaterialTheme.typography.bodySmall, color = WouldColors.TextMuted)
                }
            }
            content()
        }
    }
}

@Composable
private fun ColorSwatchesRow(
    label: String,
    selectedColor: Int,
    onSelect: (Int) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, fontSize = 13.sp, color = WouldColors.TextMuted, fontWeight = FontWeight.Medium)
        Row(
            modifier = Modifier.horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ACCENT_SWATCHES.forEach { colorInt ->
                val active = colorInt == selectedColor
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .clip(CircleShape)
                        .background(Color(colorInt))
                        .border(
                            width = if (active) 2.5.dp else 1.dp,
                            color = if (active) Color.White else Color.White.copy(alpha = 0.25f),
                            shape = CircleShape,
                        )
                        .clickable { onSelect(colorInt) },
                    contentAlignment = Alignment.Center,
                ) {
                    if (active) {
                        Icon(Icons.Rounded.Check, contentDescription = null, tint = Color.White, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun ThemesAndIconsSection(state: WouldSettingsState, appActivity: AppActivity?) {
    val ctx = LocalContext.current
    var showImportDialog by remember { mutableStateOf(false) }
    var importText by remember { mutableStateOf("") }
    val visual = state.visual

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        ExpressiveCard(
            title = "Пресеты в 1 клик (Theme Bundles)",
            subtitle = "Разом применяют тему, акцент, скругление и плотность",
        ) {
            WouldThemeBundle.entries.chunked(2).forEach { pair ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    pair.forEach { bundle ->
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = WouldColors.SurfaceContainerHigh,
                            border = BorderStroke(1.dp, Color(bundle.accentColor).copy(alpha = 0.55f)),
                            modifier = Modifier
                                .weight(1f)
                                .clickable {
                                    WouldPreferences.applyBundle(appActivity, bundle)
                                    Toast.makeText(ctx, "Пресет: ${bundle.title}", Toast.LENGTH_SHORT).show()
                                },
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Box(
                                        modifier = Modifier
                                            .size(12.dp)
                                            .clip(CircleShape)
                                            .background(Color(bundle.accentColor)),
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        bundle.title,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = WouldColors.TextPrimary,
                                    )
                                }
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    bundle.subtitle,
                                    fontSize = 11.sp,
                                    color = WouldColors.TextMuted,
                                )
                            }
                        }
                    }
                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                }
            }
        }

        ExpressiveCard(
            title = "Тема оформления",
            subtitle = "Стилизация клиента на Android (работает без Nitro)",
        ) {
            WouldThemePreset.entries.chunked(2).forEach { pair ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    pair.forEach { preset ->
                        val active = preset == state.themePreset
                        Surface(
                            shape = RoundedCornerShape(18.dp),
                            color = if (active) Color(preset.primaryColor).copy(alpha = 0.22f) else WouldColors.SurfaceContainerHigh,
                            border = BorderStroke(
                                width = if (active) 2.dp else 1.dp,
                                color = if (active) Color(preset.primaryColor) else WouldColors.OutlineSubtle,
                            ),
                            modifier = Modifier
                                .weight(1f)
                                .clickable {
                                    WouldPreferences.applyTheme(appActivity, preset, preset.accentColor)
                                },
                        ) {
                            Row(
                                modifier = Modifier.padding(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(22.dp)
                                        .clip(CircleShape)
                                        .background(
                                            Brush.linearGradient(
                                                listOf(Color(preset.primaryColor), Color(preset.secondaryColor)),
                                            ),
                                        ),
                                )
                                Spacer(Modifier.width(10.dp))
                                Text(
                                    preset.title,
                                    fontSize = 13.sp,
                                    fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                                    color = WouldColors.TextPrimary,
                                )
                            }
                        }
                    }
                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                }
            }
            Spacer(Modifier.height(4.dp))
            ColorSwatchesRow("Акцентный цвет", state.accentColor) { color ->
                WouldPreferences.applyTheme(appActivity, state.themePreset, color)
            }
        }

        ExpressiveCard(
            title = "Визуал и чистота",
            subtitle = "Скругление, плотность чата и скрытие лишнего шума",
        ) {
            Text(
                "Скругление углов: ${visual.cornerRadiusDp} dp",
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = WouldColors.TextPrimary,
            )
            Slider(
                value = visual.cornerRadiusDp.toFloat(),
                onValueChange = { v ->
                    WouldPreferences.updateVisual { it.copy(cornerRadiusDp = v.toInt().coerceIn(0, 24)) }
                },
                valueRange = 0f..24f,
                steps = 23,
            )
            Text(
                "Плотность чата",
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = WouldColors.TextPrimary,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                WouldDensity.entries.forEach { d ->
                    FilterChip(
                        selected = visual.density == d,
                        onClick = { WouldPreferences.updateVisual { it.copy(density = d) } },
                        label = { Text(d.label, fontSize = 12.sp) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            ToggleRow("Скрыть баннеры Nitro / Shop", visual.hideNitroBanners) { checked ->
                WouldPreferences.updateVisual { it.copy(hideNitroBanners = checked) }
            }
            ToggleRow("Скрыть кнопки подарков", visual.hideGiftButtons) { checked ->
                WouldPreferences.updateVisual { it.copy(hideGiftButtons = checked) }
            }
            ToggleRow("Аккуратные скроллбары", visual.sleekScrollbars) { checked ->
                WouldPreferences.updateVisual { it.copy(sleekScrollbars = checked) }
            }
        }

        ExpressiveCard(
            title = "Экспорт и импорт стиля",
            subtitle = "Только визуал (строгий whitelist без токенов и сетевых настроек)",
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                FilledTonalButton(
                    onClick = {
                        val json = WouldPreferences.exportStyleJson()
                        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                        cm?.setPrimaryClip(ClipData.newPlainText("Would Style JSON", json))
                        Toast.makeText(ctx, "JSON стиля скопирован", Toast.LENGTH_SHORT).show()
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Экспорт", fontSize = 12.sp)
                }
                FilledTonalButton(
                    onClick = {
                        importText = ""
                        showImportDialog = true
                    },
                    modifier = Modifier.weight(1f),
                ) {
                    Text("Импорт", fontSize = 12.sp)
                }
            }
            OutlinedButton(
                onClick = {
                    WouldPreferences.resetVisual(appActivity)
                    Toast.makeText(ctx, "Визуал сброшен (сеть и DoH не тронуты)", Toast.LENGTH_SHORT).show()
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Сбросить визуал (не трогает DoH / прокси)", fontSize = 12.sp)
            }
        }

        if (showImportDialog) {
            AlertDialog(
                onDismissRequest = { showImportDialog = false },
                title = { Text("Импорт JSON стиля") },
                text = {
                    OutlinedTextField(
                        value = importText,
                        onValueChange = { importText = it.take(8192) },
                        label = { Text("Вставьте JSON стиля") },
                        minLines = 4,
                        maxLines = 8,
                        modifier = Modifier.fillMaxWidth(),
                    )
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            val res = WouldPreferences.importStyleJson(appActivity, importText)
                            val msg = res.getOrElse { "Ошибка импорта: ${it.message}" }
                            Toast.makeText(ctx, msg, Toast.LENGTH_LONG).show()
                            if (res.isSuccess) showImportDialog = false
                        },
                    ) {
                        Text("Применить")
                    }
                },
                dismissButton = {
                    TextButton(onClick = { showImportDialog = false }) {
                        Text("Отмена")
                    }
                },
            )
        }

        ExpressiveCard(
            title = "Иконка приложения",
            subtitle = "5 вариантов из assets/icons/ (обновится на рабочем столе)",
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                WouldIconVariant.entries.forEach { variant ->
                    val selected = variant == state.iconVariant
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        modifier = Modifier
                            .clip(RoundedCornerShape(18.dp))
                            .background(
                                if (selected) Color(state.accentColor).copy(alpha = 0.2f)
                                else WouldColors.SurfaceContainerHigh,
                            )
                            .border(
                                width = if (selected) 2.dp else 1.dp,
                                color = if (selected) Color(state.accentColor) else WouldColors.OutlineSubtle,
                                shape = RoundedCornerShape(18.dp),
                            )
                            .clickable {
                                WouldPreferences.setAppIcon(ctx, variant)
                                Toast.makeText(ctx, "Иконка: ${variant.title}", Toast.LENGTH_SHORT).show()
                            }
                            .padding(10.dp),
                    ) {
                        Image(
                            painter = painterResource(variant.previewRes),
                            contentDescription = variant.title,
                            modifier = Modifier
                                .size(56.dp)
                                .clip(RoundedCornerShape(14.dp)),
                        )
                        Spacer(Modifier.height(6.dp))
                        Text(
                            variant.title,
                            fontSize = 11.sp,
                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                            color = WouldColors.TextPrimary,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ToggleRow(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            fontSize = 13.sp,
            color = WouldColors.TextPrimary,
            modifier = Modifier.weight(1f),
        )
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
        )
    }
}

@Composable
private fun ProfileNitroSection(
    state: WouldSettingsState,
    displayName: String,
    myId: Long,
) {
    val ctx = LocalContext.current
    val profile = state.profile
    var bannerUrlDraft by remember(profile.bannerUrl) { mutableStateOf(profile.bannerUrl) }
    var bannerBitmap by remember { mutableStateOf<Bitmap?>(null) }

    LaunchedEffect(profile.bannerUrl) {
        bannerBitmap = if (profile.bannerUrl.isNotBlank()) {
            withContext(Dispatchers.IO) {
                try {
                    val safeUrl = WouldSecurity.validatePublicHttpsUrl(profile.bannerUrl) ?: return@withContext null
                    val conn = (safeUrl.openConnection() as java.net.HttpURLConnection).apply {
                        instanceFollowRedirects = false
                        connectTimeout = 4000
                        readTimeout = 4000
                    }
                    try {
                        if (conn.responseCode != 200) return@withContext null
                        if (conn.contentLengthLong > WouldSecurity.MAX_BANNER_IMAGE_BYTES) return@withContext null
                        conn.inputStream.use { input ->
                            val buf = ByteArray(8192)
                            val out = java.io.ByteArrayOutputStream()
                            var total = 0
                            while (true) {
                                val r = input.read(buf)
                                if (r <= 0) break
                                total += r
                                if (total > WouldSecurity.MAX_BANNER_IMAGE_BYTES) return@withContext null
                                out.write(buf, 0, r)
                            }
                            BitmapFactory.decodeByteArray(out.toByteArray(), 0, out.size())
                        }
                    } finally {
                        conn.disconnect()
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
        } else null
    }

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        // Живой предпросмотр карточки профиля
        Surface(
            shape = RoundedCornerShape(26.dp),
            color = Color.Transparent,
            border = BorderStroke(1.dp, WouldColors.OutlineSubtle),
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(26.dp))
                .background(
                    if (profile.cardThemeEnabled) {
                        Brush.verticalGradient(listOf(Color(profile.cardColor1), Color(profile.cardColor2)))
                    } else {
                        Brush.verticalGradient(listOf(WouldColors.SurfaceContainer, WouldColors.SurfaceContainer))
                    },
                ),
        ) {
            Column {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(92.dp)
                        .background(
                            if (profile.bannerGradientEnabled) {
                                Brush.horizontalGradient(listOf(Color(profile.bannerColor1), Color(profile.bannerColor2)))
                            } else {
                                Brush.horizontalGradient(listOf(WouldColors.RedDeep, WouldColors.DarkBackground))
                            },
                        ),
                ) {
                    bannerBitmap?.let { bmp ->
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = null,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(modifier = Modifier.size(64.dp), contentAlignment = Alignment.Center) {
                        Canvas(modifier = Modifier.fillMaxSize()) {
                            val density = this.density
                            val path = WouldAvatarRenderer.buildShapePath(profile.avatarShape, size.width, size.height)
                            drawIntoCanvas { canvas ->
                                val nc = canvas.nativeCanvas
                                val save = nc.save()
                                nc.clipPath(path)
                                nc.drawColor(state.accentColor)
                                nc.restoreToCount(save)
                                WouldAvatarRenderer.drawFrame(
                                    nc,
                                    profile.avatarShape,
                                    profile.avatarFrame,
                                    size.width,
                                    size.height,
                                    density,
                                )
                            }
                        }
                        Text(
                            displayName.take(1).uppercase(),
                            color = Color.White,
                            fontWeight = FontWeight.ExtraBold,
                            fontSize = 22.sp,
                        )
                    }
                    Spacer(Modifier.width(14.dp))
                    Column {
                        Text(
                            text = displayName,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.ExtraBold,
                            style = if (profile.nickGradientEnabled) {
                                TextStyle(
                                    brush = Brush.horizontalGradient(
                                        listOf(Color(profile.nickColor1), Color(profile.nickColor2)),
                                    ),
                                )
                            } else {
                                TextStyle(color = Color.White)
                            },
                        )
                        val myBadges = if (myId != 0L) WouldPreferences.badgesForUser(myId, isMe = true) else emptyList()
                        if (myBadges.isNotEmpty()) {
                            Text(
                                text = myBadges.joinToString(" ") { it.icon },
                                fontSize = 15.sp,
                            )
                        }
                        Text(
                            text = "Форма: ${profile.avatarShape.label} · Рамка: ${profile.avatarFrame.label}",
                            fontSize = 12.sp,
                            color = WouldColors.TextMuted,
                        )
                    }
                }
            }
        }

        ExpressiveCard("Бесплатная Nitro-стилизация профиля", "Применяется локально к вашему профилю, аватару и нику") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Включить стилизацию", color = WouldColors.TextPrimary, fontWeight = FontWeight.Medium)
                Switch(
                    checked = profile.enabled,
                    onCheckedChange = { v -> WouldPreferences.updateProfile { it.copy(enabled = v) } },
                    colors = SwitchDefaults.colors(checkedTrackColor = Color(state.accentColor)),
                )
            }

            HorizontalDivider(color = WouldColors.OutlineSubtle)
            Text("Форма аватара", fontSize = 13.sp, color = WouldColors.TextMuted, fontWeight = FontWeight.Medium)
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AvatarShape.entries.forEach { shape ->
                    FilterChip(
                        selected = profile.avatarShape == shape,
                        onClick = { WouldPreferences.updateProfile { it.copy(avatarShape = shape) } },
                        label = { Text(shape.label) },
                        shape = RoundedCornerShape(50),
                    )
                }
            }

            Text("Рамка аватара", fontSize = 13.sp, color = WouldColors.TextMuted, fontWeight = FontWeight.Medium)
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AvatarFrame.entries.forEach { frame ->
                    FilterChip(
                        selected = profile.avatarFrame == frame,
                        onClick = { WouldPreferences.updateProfile { it.copy(avatarFrame = frame) } },
                        label = { Text(frame.label) },
                        shape = RoundedCornerShape(50),
                    )
                }
            }
        }

        ExpressiveCard("Баннер и цветная карточка") {
            OutlinedTextField(
                value = bannerUrlDraft,
                onValueChange = { bannerUrlDraft = it },
                label = { Text("URL картинки/GIF баннера (или пусто для градиента)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = {
                        val trimmed = bannerUrlDraft.trim()
                        if (trimmed.isEmpty()) {
                            WouldPreferences.updateProfile { it.copy(bannerUrl = "") }
                        } else {
                            val safe = WouldSecurity.parseExternalHttpsUrl(trimmed, allowHttp = false)
                            if (safe == null) {
                                Toast.makeText(ctx, "Разрешены только публичные HTTPS-ссылки", Toast.LENGTH_SHORT).show()
                            } else {
                                WouldPreferences.updateProfile { it.copy(bannerUrl = safe) }
                            }
                        }
                    },
                    shape = RoundedCornerShape(50),
                ) { Text("Применить URL") }
                OutlinedButton(
                    onClick = {
                        bannerUrlDraft = ""
                        WouldPreferences.updateProfile { it.copy(bannerUrl = "") }
                    },
                    shape = RoundedCornerShape(50),
                ) { Text("Сбросить") }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Градиент баннера", color = WouldColors.TextPrimary)
                Switch(
                    checked = profile.bannerGradientEnabled,
                    onCheckedChange = { v -> WouldPreferences.updateProfile { it.copy(bannerGradientEnabled = v) } },
                )
            }
            ColorSwatchesRow("Цвет баннера 1", profile.bannerColor1) { c ->
                WouldPreferences.updateProfile { it.copy(bannerColor1 = c) }
            }
            ColorSwatchesRow("Цвет баннера 2", profile.bannerColor2) { c ->
                WouldPreferences.updateProfile { it.copy(bannerColor2 = c) }
            }
            HorizontalDivider(color = WouldColors.OutlineSubtle)
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Цветная карточка профиля", color = WouldColors.TextPrimary)
                Switch(
                    checked = profile.cardThemeEnabled,
                    onCheckedChange = { v -> WouldPreferences.updateProfile { it.copy(cardThemeEnabled = v) } },
                )
            }
            ColorSwatchesRow("Карточка: основной цвет", profile.cardColor1) { c ->
                WouldPreferences.updateProfile { it.copy(cardColor1 = c) }
            }
            ColorSwatchesRow("Карточка: второй цвет", profile.cardColor2) { c ->
                WouldPreferences.updateProfile { it.copy(cardColor2 = c) }
            }
        }

        ExpressiveCard("Градиент и шрифт ника") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Градиент на ник", color = WouldColors.TextPrimary)
                Switch(
                    checked = profile.nickGradientEnabled,
                    onCheckedChange = { v -> WouldPreferences.updateProfile { it.copy(nickGradientEnabled = v) } },
                )
            }
            ColorSwatchesRow("Цвет ника 1", profile.nickColor1) { c ->
                WouldPreferences.updateProfile { it.copy(nickColor1 = c) }
            }
            ColorSwatchesRow("Цвет ника 2", profile.nickColor2) { c ->
                WouldPreferences.updateProfile { it.copy(nickColor2 = c) }
            }
            Text("Шрифт ника", fontSize = 13.sp, color = WouldColors.TextMuted, fontWeight = FontWeight.Medium)
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FONT_OPTIONS.forEach { (fontId, label) ->
                    FilterChip(
                        selected = profile.nickFontId == fontId,
                        onClick = { WouldPreferences.updateProfile { it.copy(nickFontId = fontId) } },
                        label = { Text(label) },
                        shape = RoundedCornerShape(50),
                    )
                }
            }
        }
    }
}

@Composable
private fun BadgesSection(state: WouldSettingsState, myId: Long?) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var refreshingBadges by remember { mutableStateOf(false) }
    val myBadges = remember(state.badges, state.installMeta, state.profile.hideVeteran, myId) {
        if (myId != null) WouldPreferences.badgesForUser(myId, isMe = true) else emptyList()
    }
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        ExpressiveCard(
            title = "💎 Поддержать проект",
            subtitle = "От 200 ₽ или 250 ⭐ Telegram Stars в @Would_support — значок 💎 и особый градиент ника.",
        ) {
            Button(
                onClick = {
                    val safeUrl = WouldSecurity.parseExternalHttpsUrl(state.supportUrl, allowHttp = false)
                        ?: "https://t.me/Would_support"
                    UriHandler.handle(ctx, safeUrl)
                },
                shape = RoundedCornerShape(50),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Icon(Icons.Rounded.Diamond, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Открыть ${state.supportUrl}")
            }
        }

        ExpressiveCard(
            title = "🏛️ Старожил (до 31.01.2027)",
            subtitle = "Автоматически выдаётся всем, кто установил Would Discord до конца января 2027.",
        ) {
            Text(
                text = if (state.installMeta.earlyAdopter) {
                    "Статус: АКТИВЕН · первый запуск ${state.installMeta.firstSeenAt.take(10)}"
                } else {
                    "Статус: истёк (установка после 31.01.2027)"
                },
                color = if (state.installMeta.earlyAdopter) Color(0xFF8DD1B0) else WouldColors.TextMuted,
                fontWeight = FontWeight.SemiBold,
                fontSize = 13.sp,
            )
            if (state.installMeta.earlyAdopter) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Показывать значок 🏛️ в профиле и чате", color = WouldColors.TextPrimary, fontSize = 13.sp)
                    Switch(
                        checked = !state.profile.hideVeteran,
                        onCheckedChange = { show -> WouldPreferences.updateProfile { it.copy(hideVeteran = !show) } },
                    )
                }
            }
        }

        ExpressiveCard(
            title = "Реестр значков (badges.json)",
            subtitle = "Ваши активные значки: ${if (myBadges.isEmpty()) "нет" else myBadges.joinToString(" ") { it.icon }}",
        ) {
            state.badges.forEach { badge ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(WouldColors.SurfaceContainerHigh)
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(badge.icon, fontSize = 22.sp)
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(badge.title, fontWeight = FontWeight.Bold, color = WouldColors.TextPrimary, fontSize = 14.sp)
                        Text(badge.description, color = WouldColors.TextMuted, fontSize = 12.sp)
                    }
                    if (myBadges.any { it.id == badge.id }) {
                        Icon(Icons.Rounded.Check, contentDescription = null, tint = Color(0xFF8DD1B0))
                    }
                }
            }
            FilledTonalButton(
                enabled = !refreshingBadges,
                onClick = {
                    if (refreshingBadges) return@FilledTonalButton
                    refreshingBadges = true
                    scope.launch {
                        try {
                            val updated = withContext(Dispatchers.IO) {
                                WouldPreferences.refreshRemoteBadges(ctx.applicationContext)
                            }
                            Toast.makeText(
                                ctx,
                                if (updated) "Реестр значков обновлён" else "Используется локальный badges.json",
                                Toast.LENGTH_SHORT,
                            ).show()
                        } finally {
                            refreshingBadges = false
                        }
                    }
                },
                shape = RoundedCornerShape(50),
            ) {
                Icon(Icons.Rounded.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(8.dp))
                Text(if (refreshingBadges) "Обновление..." else "Синхронизировать с badges.json")
            }
        }
    }
}

@Composable
private fun NetworkSection() {
    WouldBypassMenuCard(outerPaddingHorizontalDp = 0, outerPaddingVerticalDp = 0)
}

@Composable
private fun PluginsSection(
    state: WouldSettingsState,
    onOpenNativePlugins: () -> Unit,
) {
    var showAddDialog by remember { mutableStateOf(false) }
    var logSearch by remember { mutableStateOf("") }
    var logFilter by remember { mutableStateOf("all") } // all | deleted | edited | attachments
    val ctx = LocalContext.current
    val antiDeleteEnabled by WouldDeletedMessages.enabled.collectAsState()
    val deletedMarker by WouldDeletedMessages.marker.collectAsState()
    val deletedLogs by WouldDeletedMessages.logs.collectAsState()
    val editedLogs by WouldDeletedMessages.edits.collectAsState()
    val searchQuery = remember(logSearch) { logSearch.trim().lowercase() }
    val filteredDeleted = remember(deletedLogs, searchQuery, logFilter) {
        if (logFilter == "edited") emptyList()
        else deletedLogs.filter { rec ->
            val matchType = when (logFilter) {
                "attachments" -> rec.content.isBlank() || rec.content.contains("вложение", ignoreCase = true)
                else -> true
            }
            val matchQuery = searchQuery.isEmpty() ||
                rec.authorName.lowercase().contains(searchQuery) ||
                rec.content.lowercase().contains(searchQuery)
            matchType && matchQuery
        }
    }
    val filteredEdited = remember(editedLogs, searchQuery, logFilter) {
        if (logFilter == "deleted" || logFilter == "attachments") emptyList()
        else if (searchQuery.isEmpty()) editedLogs
        else editedLogs.filter {
            it.authorName.lowercase().contains(searchQuery) ||
                it.oldContent.lowercase().contains(searchQuery) ||
                it.newContent.lowercase().contains(searchQuery)
        }
    }
    val fmt = remember { java.text.SimpleDateFormat("HH:mm · dd.MM", java.util.Locale.getDefault()) }
    fun copyText(label: String, text: String) {
        val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as? android.content.ClipboardManager
        cm?.setPrimaryClip(android.content.ClipData.newPlainText(label, text))
        Toast.makeText(ctx, "Скопировано", Toast.LENGTH_SHORT).show()
    }
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        ExpressiveCard(
            title = "Сохранение удалённых и изменённых сообщений",
            subtitle = "Anti-Delete + Anti-Edit: удалённые остаются в чате с выбранным знаком ($deletedMarker), а старые версии правок пишутся в журнал.",
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("Сохранять удалённые и правки", color = WouldColors.TextPrimary, fontWeight = FontWeight.Medium)
                    Text(
                        "Удалённых: ${deletedLogs.size} · Правок: ${editedLogs.size} (локально)",
                        color = WouldColors.TextMuted,
                        fontSize = 12.sp,
                    )
                }
                Switch(
                    checked = antiDeleteEnabled,
                    onCheckedChange = { WouldDeletedMessages.setEnabled(it) },
                    colors = SwitchDefaults.colors(checkedTrackColor = Color(state.accentColor)),
                )
            }
            Text("Знак удалённого сообщения", color = WouldColors.TextMuted, fontSize = 12.sp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                WouldDeletedMessages.DELETED_MARKERS.forEach { (symbol, label) ->
                    val selected = deletedMarker == symbol
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(if (selected) Color(state.accentColor).copy(alpha = 0.25f) else WouldColors.SurfaceContainerHigh)
                            .border(
                                width = 1.dp,
                                color = if (selected) Color(state.accentColor) else WouldColors.OutlineSubtle,
                                shape = RoundedCornerShape(10.dp),
                            )
                            .clickable {
                                WouldDeletedMessages.setMarker(symbol)
                                com.discord.plugins.PluginUiRegistry.notifyMessagesChanged()
                            }
                            .padding(horizontal = 10.dp, vertical = 6.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = if (symbol == "удалено") label else symbol,
                            color = if (selected) WouldColors.TextPrimary else WouldColors.TextMuted,
                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                            fontSize = 13.sp,
                        )
                    }
                }
            }
            if (deletedLogs.isNotEmpty() || editedLogs.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    listOf(
                        "all" to "Все",
                        "deleted" to "Удалённые",
                        "edited" to "Правки",
                        "attachments" to "Вложения",
                    ).forEach { (id, label) ->
                        FilterChip(
                            selected = logFilter == id,
                            onClick = { logFilter = id },
                            label = { Text(label, fontSize = 12.sp) },
                            shape = RoundedCornerShape(50),
                        )
                    }
                }
                OutlinedTextField(
                    value = logSearch,
                    onValueChange = { logSearch = it },
                    label = { Text("Поиск по автору или тексту...") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (filteredDeleted.isNotEmpty()) {
                HorizontalDivider(color = WouldColors.OutlineSubtle)
                Text("Недавние удалённые (${filteredDeleted.size}, нажми, чтобы скопировать)", color = WouldColors.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                filteredDeleted.take(15).forEach { rec ->
                    val textVal = rec.content.ifBlank { "[без текста / вложение]" }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(WouldColors.SurfaceContainerHigh)
                            .clickable { copyText("Удалённое сообщение", rec.content.ifBlank { textVal }) }
                            .padding(10.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(rec.authorName, color = Color(state.accentColor), fontWeight = FontWeight.Bold, fontSize = 12.sp)
                            Text(fmt.format(java.util.Date(rec.deletedAtMs)), color = WouldColors.TextMuted, fontSize = 10.sp)
                        }
                        Text(
                            textVal,
                            color = WouldColors.TextMuted,
                            fontSize = 12.sp,
                            maxLines = 3,
                        )
                    }
                }
            }
            if (filteredEdited.isNotEmpty()) {
                HorizontalDivider(color = WouldColors.OutlineSubtle)
                Text("Недавние изменения (${filteredEdited.size}, нажми, чтобы скопировать)", color = WouldColors.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                filteredEdited.take(15).forEach { rec ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .background(WouldColors.SurfaceContainerHigh)
                            .clickable { copyText("Старая версия", rec.oldContent) }
                            .padding(10.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(rec.authorName, color = WouldColors.SupporterCyan, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                            Text(fmt.format(java.util.Date(rec.editedAtMs)), color = WouldColors.TextMuted, fontSize = 10.sp)
                        }
                        Text("Было: ${rec.oldContent}", color = WouldColors.TextMuted, fontSize = 11.sp, maxLines = 2)
                        Text("Стало: ${rec.newContent}", color = WouldColors.TextPrimary, fontSize = 11.sp, maxLines = 2)
                    }
                }
            }
            if (deletedLogs.isNotEmpty() || editedLogs.isNotEmpty()) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FilledTonalButton(
                        onClick = {
                            val sb = StringBuilder()
                            if (deletedLogs.isNotEmpty()) {
                                sb.appendLine("=== Удалённые сообщения (${deletedLogs.size}) ===")
                                deletedLogs.forEach { rec ->
                                    sb.appendLine("[${fmt.format(java.util.Date(rec.deletedAtMs))}] ${rec.authorName}: ${rec.content.ifBlank { "[вложение]" }}")
                                }
                            }
                            if (editedLogs.isNotEmpty()) {
                                if (sb.isNotEmpty()) sb.appendLine()
                                sb.appendLine("=== Изменённые сообщения (${editedLogs.size}) ===")
                                editedLogs.forEach { rec ->
                                    sb.appendLine("[${fmt.format(java.util.Date(rec.editedAtMs))}] ${rec.authorName}: ${rec.oldContent} -> ${rec.newContent}")
                                }
                            }
                            copyText("Журнал Would Discord", sb.toString())
                        },
                        shape = RoundedCornerShape(50),
                    ) {
                        Text("Скопировать всё")
                    }
                    OutlinedButton(
                        onClick = { WouldDeletedMessages.clearAll() },
                        shape = RoundedCornerShape(50),
                    ) {
                        Icon(Icons.Rounded.Delete, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Очистить")
                    }
                }
            }
        }

        ExpressiveCard(
            title = "Пользовательские расширения и скрипты",
            subtitle = "Скрипты правил сообщений и встроенные модули Would Discord",
        ) {
            state.scripts.forEach { script ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(WouldColors.SurfaceContainerHigh)
                        .padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Code, contentDescription = null, tint = Color(state.accentColor))
                    Spacer(Modifier.width(10.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(script.name, fontWeight = FontWeight.Bold, color = WouldColors.TextPrimary, fontSize = 14.sp)
                        Text(script.description, color = WouldColors.TextMuted, fontSize = 12.sp)
                    }
                    if (!script.builtIn) {
                        IconButton(onClick = { WouldPreferences.deleteScript(script.id) }) {
                            Icon(Icons.Rounded.Delete, contentDescription = "Удалить", tint = WouldColors.RedPrimary)
                        }
                    }
                    Switch(
                        checked = script.enabled,
                        onCheckedChange = { WouldPreferences.toggleScript(script.id) },
                    )
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(
                    onClick = { showAddDialog = true },
                    shape = RoundedCornerShape(50),
                ) {
                    Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Добавить скрипт")
                }
                OutlinedButton(
                    onClick = onOpenNativePlugins,
                    shape = RoundedCornerShape(50),
                ) {
                    Text("APK-плагины")
                }
            }
        }
    }

    if (showAddDialog) {
        var name by remember { mutableStateOf("") }
        var pattern by remember { mutableStateOf("") }
        var replacement by remember { mutableStateOf("") }
        var ruleType by remember { mutableStateOf("replace") }

        AlertDialog(
            onDismissRequest = { showAddDialog = false },
            containerColor = WouldColors.SurfaceContainer,
            titleContentColor = WouldColors.TextPrimary,
            textContentColor = WouldColors.TextPrimary,
            title = { Text("Новый скрипт / расширение") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = name, onValueChange = { name = it }, label = { Text("Название") }, singleLine = true)
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        listOf("replace" to "Замена", "prefix" to "Префикс", "suffix" to "Суффикс").forEach { (id, lbl) ->
                            FilterChip(
                                selected = ruleType == id,
                                onClick = { ruleType = id },
                                label = { Text(lbl, fontSize = 11.sp) },
                            )
                        }
                    }
                    if (ruleType == "replace") {
                        OutlinedTextField(value = pattern, onValueChange = { pattern = it }, label = { Text("Что заменять") }, singleLine = true)
                    }
                    OutlinedTextField(value = replacement, onValueChange = { replacement = it }, label = { Text("На что / текст") }, singleLine = true)
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        if (name.isNotBlank() && replacement.isNotBlank()) {
                            WouldPreferences.addOrUpdateScript(
                                WouldUserScript(
                                    id = "usr_${System.currentTimeMillis()}",
                                    name = name.trim(),
                                    description = if (ruleType == "replace") "$pattern → $replacement" else "$ruleType: $replacement",
                                    ruleType = ruleType,
                                    pattern = pattern,
                                    replacement = replacement,
                                    enabled = true,
                                    builtIn = false,
                                ),
                            )
                            showAddDialog = false
                        }
                    },
                ) { Text("Сохранить") }
            },
            dismissButton = {
                TextButton(onClick = { showAddDialog = false }) { Text("Отмена") }
            },
        )
    }
}
