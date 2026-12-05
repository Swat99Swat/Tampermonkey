// ==UserScript==
// @name         Universal Video Skip Button
// @namespace    https://github.com/
// @version      1.6
// @description  Универсальная кнопка пропусков для всех плееров, включая YouTube
// @author       You
// @match        *://*/*
// @exclude      *://*.tiktok.com/*
// @exclude      *://*.instagram.com/*
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    // ================= НАСТРОЙКИ =================
    const DEFAULT_SKIP_SECONDS = 82; // Время пропуска в секундах
    // =============================================

    const style = document.createElement('style');
    style.textContent = `
        .uv-skip-container {
            position: absolute;
            right: 15px;
            bottom: 135px;
            z-index: 2147483647;
            opacity: 0;
            transition: opacity 0.3s ease-in-out;
            pointer-events: none;
            font-family: Roboto, Arial, sans-serif;
        }
        .uv-skip-container.uv-visible {
            opacity: 1;
            pointer-events: auto;
        }
        .uv-skip-btn {
            background-color: rgba(0, 0, 0, 0.75);
            color: #ffffff;
            border: 1px solid rgba(255, 255, 255, 0.3);
            padding: 8px 14px;
            border-radius: 4px;
            cursor: pointer;
            font-size: 14px;
            font-weight: bold;
            display: flex;
            align-items: center;
            gap: 6px;
            backdrop-filter: blur(4px);
            transition: background-color 0.2s;
            user-select: none;
        }
        .uv-skip-btn:hover {
            background-color: rgba(0, 0, 0, 0.9);
            border-color: rgba(255, 255, 255, 0.6);
        }
    `;
    (document.head || document.documentElement).appendChild(style);

    function initVideoSkipper(video) {
        const wrapper = video.closest('#movie_player') || video.closest('.html5-video-player') || video.parentElement;
        if (!wrapper || wrapper.dataset.uvSkipperInitialized) return;
        wrapper.dataset.uvSkipperInitialized = 'true';

        if (window.getComputedStyle(wrapper).position === 'static') {
            wrapper.style.position = 'relative';
        }

        const container = document.createElement('div');
        container.className = 'uv-skip-container';

        const btn = document.createElement('button');
        btn.className = 'uv-skip-btn';
        btn.appendChild(document.createTextNode('Пропустить '));
        const sub = document.createElement('span');
        sub.style.cssText = 'font-weight: normal; opacity: 0.8;';
        sub.textContent = `(${DEFAULT_SKIP_SECONDS}с)`;
        btn.appendChild(sub);

        container.appendChild(btn);
        wrapper.appendChild(container);

        // Не даём плееру реагировать на клики по нашей кнопке
        ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick'].forEach(type => {
            btn.addEventListener(type, e => e.stopPropagation());
        });

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            if (!isNaN(video.duration) && isFinite(video.duration)) {
                video.currentTime = Math.min(video.currentTime + DEFAULT_SKIP_SECONDS, video.duration);
            } else {
                video.currentTime += DEFAULT_SKIP_SECONDS;
            }
        });

        let hideTimer = null;

        document.addEventListener('mousemove', (e) => {
            if (!wrapper.isConnected) return;
            const rect = wrapper.getBoundingClientRect();

            if (e.clientX >= rect.left && e.clientX <= rect.right &&
                e.clientY >= rect.top && e.clientY <= rect.bottom) {

                const x = e.clientX - rect.left;
                const y = e.clientY - rect.top;

                // Правый нижний угол (правые 40%, нижние 40%)
                if (x >= rect.width * 0.6 && y >= rect.height * 0.6) {
                    container.classList.add('uv-visible');
                    if (hideTimer) clearTimeout(hideTimer);
                    hideTimer = setTimeout(() => {
                        container.classList.remove('uv-visible');
                    }, 3000);
                }
            }
        }, { capture: true, passive: true });
    }

    function scanVideos() {
        document.querySelectorAll('video').forEach(initVideoSkipper);
    }

    setInterval(scanVideos, 1500);
    scanVideos();

    new MutationObserver(scanVideos).observe(document.body, { childList: true, subtree: true });
})();
