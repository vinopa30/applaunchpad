using UnityEngine;
using UnityEngine.UIElements;

/// <summary>A few moving shapes with an interface over them: a stand-in for a real game.</summary>
public sealed class SampleGame : MonoBehaviour
{
    [SerializeField] UIDocument labels;
    [SerializeField] Material material;
    Transform[] shapes = new Transform[0];
    string current;
    float time, speed;

    public static SampleGame Instance { get; private set; }

    void Awake() => Instance = this;

    void Start()
    {
        if (current == null) Show("orbit", 1f, 9);
    }

    public void Show(string scene, float withSpeed, int count)
    {
        foreach (var old in shapes) Destroy(old.gameObject);
        current = scene;
        speed = withSpeed;
        time = 0f;
        shapes = new Transform[count];
        for (var i = 0; i < count; i++)
        {
            var kind = scene == "wave" ? PrimitiveType.Cube : scene == "gem" ? PrimitiveType.Capsule : PrimitiveType.Sphere;
            var shape = GameObject.CreatePrimitive(kind);
            shape.transform.SetParent(transform, false);
            var paint = new Material(material) { color = Color.HSVToRGB((float)i / count, 0.65f, 0.95f) };
            shape.GetComponent<Renderer>().sharedMaterial = paint;
            shapes[i] = shape.transform;
        }
        Camera.main.transform.position = scene == "gem" ? new Vector3(0f, 0f, -4f) : new Vector3(0f, 4f, -11f);
        Camera.main.transform.LookAt(Vector3.zero);
        labels.rootVisualElement.Q<Label>("title").text = scene == "wave" ? "Wave Garden" : scene == "gem" ? "Gem" : "Orbit Park";
        Move();
    }

    void Update()
    {
        time += Time.deltaTime * speed;
        Move();
        labels.rootVisualElement.Q<Label>("clock").text = $"Time {time:0.00}";
    }

    void Move()
    {
        for (var i = 0; i < shapes.Length; i++)
        {
            var turn = time + i * Mathf.PI * 2f / shapes.Length;
            if (current == "wave")
            {
                var across = i - (shapes.Length - 1) / 2f;
                shapes[i].localPosition = new Vector3(across * 1.3f, Mathf.Sin(time * 2f + i * 0.6f), 0f);
            }
            else if (current == "gem") shapes[i].localPosition = Vector3.zero;
            else shapes[i].localPosition = new Vector3(Mathf.Cos(turn) * 4f, Mathf.Sin(turn * 2f) * 0.6f, Mathf.Sin(turn) * 4f);
            shapes[i].localRotation = Quaternion.Euler(time * 40f, time * 60f + i * 20f, 30f);
        }
    }
}
