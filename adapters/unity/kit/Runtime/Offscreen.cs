using System;
using System.Collections.Generic;
using System.Linq;
using UnityEngine;
using UnityEngine.Experimental.Rendering;
using UnityEngine.Rendering;
using UnityEngine.UIElements;

namespace StoreShootKit
{
    /// <summary>
    /// Draws the game and its interface into pictures of any size, whatever the size of the screen.
    /// The game's cameras, its uGUI canvases and its UI Toolkit panels are each pointed at a texture of the
    /// exact size, so the interface lays itself out for that size; the three are then laid over each other.
    /// </summary>
    [DefaultExecutionOrder(32000)] // after the game's own LateUpdate, so cameras and canvases it just made are caught
    sealed class Offscreen : MonoBehaviour
    {
        // Canvases are moved to this layer so that the interface camera draws nothing else.
        const int InterfaceLayer = 31;

        RenderTexture world, canvases, panels, picture;
        Texture2D copy;
        Material composite;
        Camera interfaceCamera;
        readonly HashSet<PanelSettings> ourPanels = new();
        bool interfaceOn, hasPanels;

        /// <summary>How many live canvases and UI Toolkit documents the last frame had.</summary>
        public int InterfaceParts { get; private set; }

        void Awake()
        {
            composite = new Material(Resources.Load<Shader>("StoreShootComposite"));
            var holder = new GameObject("StoreShoot interface camera");
            holder.transform.SetParent(transform, false);
            interfaceCamera = holder.AddComponent<Camera>();
            interfaceCamera.orthographic = true;
            interfaceCamera.nearClipPlane = 0.1f;
            interfaceCamera.farClipPlane = 10f;
            interfaceCamera.clearFlags = CameraClearFlags.SolidColor;
            interfaceCamera.backgroundColor = Color.clear;
            interfaceCamera.cullingMask = 1 << InterfaceLayer;
            // either of these could put a texture without alpha between the camera and ours
            interfaceCamera.allowHDR = false;
            interfaceCamera.allowMSAA = false;
            interfaceCamera.enabled = false;
        }

        public void Begin(int width, int height, bool withInterface)
        {
            interfaceOn = withInterface;
            if (picture != null && picture.width == width && picture.height == height) return;
            // the scriptable pipelines do their own smoothing; the built-in one takes it from the target
            var samples = GraphicsSettings.currentRenderPipeline == null ? Mathf.Max(1, QualitySettings.antiAliasing) : 1;
            var old = new[] { world, canvases, panels, picture };
            world = Texture("world", width, height, samples);
            canvases = Texture("canvases", width, height, 1);
            panels = Texture("panels", width, height, 1);
            picture = Texture("picture", width, height, 1);
            // LateUpdate points them at the new texture before the next frame is drawn
            foreach (var camera in Camera.allCameras)
            {
                if (camera.targetTexture != null && Array.IndexOf(old, camera.targetTexture) >= 0) camera.targetTexture = null;
            }
            foreach (var panel in ourPanels) if (panel != null) panel.targetTexture = panels;
            interfaceCamera.targetTexture = canvases;
            Destroy(copy);
            copy = new Texture2D(width, height, TextureFormat.RGB24, false);
            foreach (var texture in old) if (texture != null) { texture.Release(); Destroy(texture); }
        }

        static RenderTexture Texture(string name, int width, int height, int samples)
        {
            var colour = QualitySettings.activeColorSpace == ColorSpace.Linear
                ? GraphicsFormat.R8G8B8A8_SRGB : GraphicsFormat.R8G8B8A8_UNorm;
            var texture = new RenderTexture(new RenderTextureDescriptor(width, height, colour,
                GraphicsFormatUtility.GetDepthStencilFormat(24, 8)) { msaaSamples = samples }) { name = "StoreShoot " + name };
            if (!texture.Create()) throw new InvalidOperationException($"no {width}x{height} texture could be made");
            RenderTexture.active = texture;
            GL.Clear(true, true, Color.clear);
            RenderTexture.active = null;
            return texture;
        }

        // Every frame, because a game may open a window or make a camera at any moment.
        void LateUpdate()
        {
            if (picture == null) return;
            foreach (var camera in Camera.allCameras)
            {
                if (camera != interfaceCamera && camera.targetTexture == null && camera.targetDisplay == 0) camera.targetTexture = world;
            }
            InterfaceParts = 0;
            RedirectCanvases();
            RedirectPanels();
        }

        void RedirectCanvases()
        {
            foreach (var canvas in FindObjectsByType<Canvas>(FindObjectsSortMode.None))
            {
                if (!canvas.isRootCanvas || canvas.renderMode == RenderMode.WorldSpace) continue;
                if (canvas.renderMode == RenderMode.ScreenSpaceOverlay || canvas.worldCamera == null)
                {
                    canvas.renderMode = RenderMode.ScreenSpaceCamera;
                    canvas.worldCamera = interfaceCamera;
                    canvas.planeDistance = 1f;
                }
                if (canvas.worldCamera == interfaceCamera) SetLayer(canvas.transform);
                // a canvas on one of the game's own cameras is part of that camera's picture
                else if (!interfaceOn) { canvas.enabled = false; continue; }
                InterfaceParts++;
            }
            interfaceCamera.enabled = interfaceOn;
        }

        static void SetLayer(Transform part)
        {
            part.gameObject.layer = InterfaceLayer;
            foreach (Transform child in part) SetLayer(child);
        }

        void RedirectPanels()
        {
            var live = FindObjectsByType<UIDocument>(FindObjectsSortMode.None)
                .Where(d => d.isActiveAndEnabled && d.panelSettings != null)
                .Select(d => d.panelSettings).Distinct()
                // a panel the game itself draws on a texture is a screen inside its world
                .Where(p => ourPanels.Contains(p) || p.targetTexture == null)
                .OrderBy(p => p.sortingOrder).ToList();
            for (var i = 0; i < live.Count; i++)
            {
                var panel = live[i];
                ourPanels.Add(panel);
                if (panel.targetTexture != panels) panel.targetTexture = panels;
                // the lowest one wipes the last frame away, the others draw over it
                panel.clearColor = i == 0;
                panel.colorClearValue = Color.clear;
                panel.clearDepthStencil = true;
            }
            InterfaceParts += live.Count;
            hasPanels = live.Count > 0;
        }

        /// <summary>The frame that was just drawn, as RGB rows (no alpha).</summary>
        public byte[] Grab()
        {
            Graphics.Blit(world, picture);
            if (interfaceOn)
            {
                Graphics.Blit(canvases, picture, composite);
                if (hasPanels) Graphics.Blit(panels, picture, composite);
            }
            RenderTexture.active = picture;
            copy.ReadPixels(new Rect(0, 0, picture.width, picture.height), 0, 0, false);
            RenderTexture.active = null;
            return copy.GetRawTextureData();
        }

        /// <summary>True when every pixel has the same colour: nothing was drawn.</summary>
        public static bool IsFlat(byte[] rgb)
        {
            for (var i = 3; i < rgb.Length; i++) if (rgb[i] != rgb[i - 3]) return false;
            return true;
        }
    }
}
