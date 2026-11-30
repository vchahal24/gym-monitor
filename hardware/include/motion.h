#pragma once
#include <cmath>
#include <cstdint>

enum class State { Available, Active, Resting };

inline const char *stateName(State state) {
    switch (state) {
        case State::Active: return "ACTIVE";
        case State::Resting: return "RESTING";
        default: return "AVAILABLE";
    }
}

struct Acceleration { float x, y, z; };

class Motion {
public:
    // A movement sample has at least this much dynamic acceleration (g).
    static constexpr float thresholdG = 0.15f;
    // Consecutive movement samples that make a confirmed movement (ignores single spikes).
    static constexpr unsigned confirmSamples = 4;
    // Time between samples (50 Hz); main.cpp checks that sampleMs matches.
    static constexpr uint32_t sampleIntervalMs = 20;
    // AVAILABLE -> ACTIVE looks back over this window.
    static constexpr uint32_t activationWindowMs = 1500;
    // Movement samples inside the window must add up to this much; gaps are fine.
    static constexpr uint32_t activationMoveMs = 600;
    // ACTIVE -> RESTING after this long without confirmed movement.
    static constexpr uint32_t restingDelayMs = 5000;
#ifdef GT_BENCH
    // RESTING -> AVAILABLE this long after the last confirmed movement (bench profile).
    static constexpr uint32_t restTimeoutMs = 20000;
#else
    // RESTING -> AVAILABLE this long after the last confirmed movement (gym profile).
    static constexpr uint32_t restTimeoutMs = 300000;
#endif

    State update(Acceleration sample, uint32_t now) {
        if (!initialized) {
            gravity = sample;
            initialized = true;
        }
        const float x = sample.x - gravity.x, y = sample.y - gravity.y, z = sample.z - gravity.z;
        dynamicG = std::sqrt(x*x + y*y + z*z);
        // A slow gravity estimate follows changes in orientation. Sample at 50 Hz.
        gravity.x += 0.025f*x;
        gravity.y += 0.025f*y;
        gravity.z += 0.025f*z;
        const bool moving = dynamicG >= thresholdG;
        // Running count of movement samples over the last windowSamples samples.
        movingInWindow += unsigned(moving) - unsigned(window[head]);
        window[head] = moving;
        head = (head + 1) % windowSamples;
        bool confirmed = false;
        if (moving) {
            if (consecutive < confirmSamples) ++consecutive;
            confirmed = consecutive == confirmSamples;
        } else {
            consecutive = 0;
        }
        if (state == State::Available) {
            if (movingInWindow >= activationSamples) {
                lastMotion = now;
                state = State::Active;
            }
        } else if (confirmed) {
            lastMotion = now;
            state = State::Active;
        }
        if (state != State::Available && now - lastMotion >= restTimeoutMs) state = State::Available;
        else if (state == State::Active && now - lastMotion >= restingDelayMs) state = State::Resting;
        return state;
    }

    State state = State::Available;
    float dynamicG = 0;
private:
    static constexpr unsigned windowSamples = activationWindowMs / sampleIntervalMs;
    static constexpr unsigned activationSamples = activationMoveMs / sampleIntervalMs;
    static_assert(activationSamples > 0 && activationSamples <= windowSamples, "activation needs 0 < move <= window");
    static_assert(restingDelayMs < restTimeoutMs, "RESTING must come before AVAILABLE");

    bool initialized = false;
    Acceleration gravity{};
    unsigned consecutive = 0;
    uint32_t lastMotion = 0;
    bool window[windowSamples] = {};
    unsigned head = 0, movingInWindow = 0;
};

// Firmware profile name, printed once on boot over USB serial.
inline const char *motionProfile() {
#ifdef GT_BENCH
    return "bench";
#else
    return "gym";
#endif
}
