(function () {
    // 悬停提示（title）汉化：已有中文提示保留，英文占位/文案改用对应界面文案
    function localizeTitle(element, fallbackKey) {
        if (!element.hasAttribute('title')) { return; }
        const current = element.getAttribute('title') || "";
        if (/[\u3400-\u9fff]/.test(current)) { return; }
        const key = element.dataset.i18nTitle || fallbackKey;
        if (!key) { return; }
        const text = i18n(key);
        if (text) { element.setAttribute('title', text); }
    }
    document.querySelectorAll('[data-i18n]').forEach(function (element) {
        element.innerHTML = i18n(element.dataset.i18n) ?? element.dataset.i18n;
        localizeTitle(element, element.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-title]').forEach(function (element) {
        const text = i18n(element.dataset.i18nTitle);
        if (text) { element.setAttribute('title', text); }
    });
    document.querySelectorAll('[data-i18n-outer]').forEach(function (element) {
        element.outerHTML = i18n(element.dataset.i18nOuter) ?? element.dataset.i18nOuter;
    });
    document.querySelectorAll('i18n').forEach(function (element) {
        element.outerHTML = i18n(element.innerHTML) ?? element.innerHTML;
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(function (element) {
        element.setAttribute('placeholder', i18n(element.dataset.i18nPlaceholder) ?? element.dataset.i18nPlaceholder);
    });
    document.title = i18n(document.title) ?? document.title;
})();