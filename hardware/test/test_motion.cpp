// Native tests for Motion (include/motion.h). No hardware or PlatformIO needed:
//   g++ -std=c++11 -Wall -Wextra -Iinclude test/test_motion.cpp -o test_motion && ./test_motion
//   g++ -std=c++11 -Wall -Wextra -Iinclude -DGT_BENCH test/test_motion.cpp -o test_motion && ./test_motion
// Signals are synthetic 50 Hz accelerometer samples in g, with gravity on +z at rest.
#include "motion.h"
#include <cstdio>
#include <cstdlib>
#include <string>

namespace {
constexpr float pi = 3.14159265f;
int failures = 0, checks = 0;

#define CHECK(cond) do { ++checks; if (!(cond)) { ++failures; \
    std::printf("  FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); } } while (0)

// Small repeatable noise, about +/-0.01 g, like the sensor at rest.
float noise() {
    static uint32_t seed = 12345;
    seed = seed*1664525u + 1013904223u;
    return (float((seed >> 8) & 0xffff) / 65535.0f - 0.5f) * 0.02f;
}

struct Rig {
    Motion motion;
    uint32_t now;
    Acceleration gravity{0, 0, 1};
    uint32_t firstActive = 0;
    bool wasActive = false, leftActive = false;

    explicit Rig(uint32_t start = 1000) : now(start) { feed(0, 0, 0); }

    void sample(float x, float y, float z) {
        const State s = motion.update({gravity.x + x + noise(), gravity.y + y + noise(), gravity.z + z + noise()}, now);
        if (s == State::Active && !wasActive) { wasActive = true; firstActive = now; }
        if (wasActive && s != State::Active) leftActive = true;
        now += Motion::sampleIntervalMs;
    }
    void feed(float x, float y, float z) { sample(x, y, z); }
    // shaking at 5 Hz along x, peak amp g
    void move(uint32_t ms, float amp = 0.6f) {
        for (uint32_t t = 0; t < ms; t += Motion::sampleIntervalMs)
            sample(amp*std::sin(2*pi*5*t/1000.0f), 0, 0);
    }
    void still(uint32_t ms) {
        for (uint32_t t = 0; t < ms; t += Motion::sampleIntervalMs) sample(0, 0, 0);
    }
    // constant acceleration along x for ms
    void push(uint32_t ms, float g) {
        for (uint32_t t = 0; t < ms; t += Motion::sampleIntervalMs) sample(g, 0, 0);
    }
    State state() const { return motion.state; }
    // returns how long (ms) until the state differs from s, at most limit
    uint32_t stillUntilNot(State s, uint32_t limit) {
        const uint32_t start = now;
        while (now - start < limit && motion.state == s) sample(0, 0, 0);
        return now - start;
    }
};

// a lifting set that ends with ACTIVE, used as a starting point
void startSet(Rig &rig) {
    for (int rep = 0; rep < 4; ++rep) { rig.move(800); rig.still(400); }
    rig.move(800);
}

void singleKnock() {
    for (uint32_t ms : {100u, 160u, 200u}) {
        Rig rig;
        rig.move(ms, 1.5f);
        rig.still(2000);
        CHECK(!rig.wasActive);
        CHECK(rig.state() == State::Available);
    }
}

void brushingPastTwice() {
    Rig rig;
    rig.move(300, 0.8f);
    rig.still(3000);
    rig.move(300, 0.8f);
    rig.still(2000);
    CHECK(!rig.wasActive);
}

void legExtensionReps() {
    for (uint32_t pause : {300u, 450u, 600u}) {
        Rig rig;
        const uint32_t start = rig.now;
        for (int rep = 0; rep < 12; ++rep) { rig.move(800); rig.still(pause); }
        CHECK(rig.wasActive);
        CHECK(rig.firstActive - start <= 1500);
        CHECK(!rig.leftActive);
        CHECK(rig.state() == State::Active);
    }
}

void slowRepsWithPauses() {
    Rig rig;
    const uint32_t start = rig.now;
    for (int rep = 0; rep < 8; ++rep) { rig.move(1200, 0.35f); rig.still(1000); }
    CHECK(rig.wasActive);
    CHECK(rig.firstActive - start <= 3*2200);  // within 3 reps
    CHECK(!rig.leftActive);
}

// Slow, smooth reps: at constant speed the accelerometer only sees the speed-up and
// slow-down at each end of the rep, so detection relies on those. Calibration must check
// this on the real machine (see README, "Calibration").
void slowSmoothReps() {
    // 0.3 g to start and stop, 1.4 s at constant speed in between: the turnarounds are enough
    Rig rig;
    for (int rep = 0; rep < 6; ++rep) {
        rig.push(300, 0.3f); rig.push(1400, 0); rig.push(300, -0.3f);   // out
        rig.push(300, -0.3f); rig.push(1400, 0); rig.push(300, 0.3f);   // back
    }
    CHECK(rig.wasActive);
    CHECK(rig.firstActive - 1000 <= 2*4000);
    CHECK(!rig.leftActive);
    // very gentle reps that never reach thresholdG are not seen at all (known limit)
    Rig gentle;
    for (int rep = 0; rep < 6; ++rep) {
        gentle.push(300, 0.1f); gentle.push(1400, 0); gentle.push(300, -0.1f);
        gentle.push(300, -0.1f); gentle.push(1400, 0); gentle.push(300, 0.1f);
    }
    CHECK(!gentle.wasActive);
}

void stopFourVersusSix() {
    Rig rig;
    startSet(rig);
    CHECK(rig.state() == State::Active);
    rig.still(4000);
    CHECK(rig.state() == State::Active);
    rig.still(2000);
    CHECK(rig.state() == State::Resting);
    // and exactly restingDelayMs after the last movement, within a couple of samples
    Rig exact;
    startSet(exact);
    const uint32_t waited = exact.stillUntilNot(State::Active, 10000);
    CHECK(waited >= Motion::restingDelayMs - 100 && waited <= Motion::restingDelayMs + 60);
}

void restingResumesAndResetsTimeout() {
    Rig rig;
    startSet(rig);
    rig.still(Motion::restingDelayMs + 1000);
    CHECK(rig.state() == State::Resting);
    const uint32_t restedFor = Motion::restingDelayMs + 1000;
    rig.move(200);  // resuming, 10 samples is plenty for a confirmed movement
    CHECK(rig.state() == State::Active);
    // the timeout counts from this movement: by the old timer it would already be AVAILABLE
    rig.still(Motion::restTimeoutMs - 500);
    CHECK(restedFor + Motion::restTimeoutMs - 500 > Motion::restTimeoutMs);
    CHECK(rig.state() == State::Resting);
    const uint32_t more = rig.stillUntilNot(State::Resting, 2000);
    CHECK(rig.state() == State::Available);
    CHECK(more <= 500 + 60);
}

void timeoutToAvailable() {
#ifdef GT_BENCH
    CHECK(Motion::restTimeoutMs == 20000);
    CHECK(std::string(motionProfile()) == "bench");
#else
    CHECK(Motion::restTimeoutMs == 300000);
    CHECK(std::string(motionProfile()) == "gym");
#endif
    Rig rig;
    startSet(rig);
    rig.still(Motion::restTimeoutMs - 200);
    CHECK(rig.state() == State::Resting);
    rig.still(300);
    CHECK(rig.state() == State::Available);
    // AVAILABLE again needs the full activation, not a single confirmed movement
    rig.move(200);
    CHECK(rig.state() == State::Available);
}

void gravityFollowsTilt() {
    // slow tilt: 30 degrees over 3 s stays AVAILABLE and the filter settles
    Rig rig;
    for (int i = 0; i <= 150; ++i) {
        const float a = (30*pi/180) * i / 150;
        rig.gravity = {std::sin(a), 0, std::cos(a)};
        rig.feed(0, 0, 0);
    }
    rig.still(2000);
    CHECK(!rig.wasActive);
    CHECK(rig.motion.dynamicG < 0.05f);
    // movement still shows up at the new angle
    rig.move(1000);
    CHECK(rig.state() == State::Active);

    // known limit: a sudden 90 degree flip looks like movement for about 2 s, then settles
    Rig flip;
    flip.gravity = {1, 0, 0};
    flip.still(3000);
    CHECK(flip.wasActive);
    CHECK(flip.motion.dynamicG < 0.05f);
}

void millisWrap() {
    Rig rig(0xFFFFFFFFu - 2500);  // millis() wraps during the set
    startSet(rig);
    CHECK(rig.now < 0x80000000u);  // it did wrap
    CHECK(rig.state() == State::Active);
    rig.still(4000);
    CHECK(rig.state() == State::Active);
    rig.still(2000);
    CHECK(rig.state() == State::Resting);
    rig.still(Motion::restTimeoutMs - 6000 - 200);
    CHECK(rig.state() == State::Resting);
    rig.still(300);
    CHECK(rig.state() == State::Available);

    // wrap while RESTING
    Rig late(0xFFFFFFFFu - 10000);
    startSet(late);
    late.still(Motion::restingDelayMs + 500);
    CHECK(late.state() == State::Resting);
    const uint32_t more = late.stillUntilNot(State::Resting, Motion::restTimeoutMs);
    CHECK(late.state() == State::Available);
    CHECK(Motion::restingDelayMs + 500 + more <= Motion::restTimeoutMs + 60);
}

void run(const char *name, void (*test)()) {
    const int before = failures;
    test();
    std::printf("%s %s\n", failures == before ? "ok  " : "FAIL", name);
}
}

int main() {
    std::printf("Motion tests, %s profile (restTimeoutMs %lu)\n", motionProfile(), (unsigned long)Motion::restTimeoutMs);
    run("1 single knock stays AVAILABLE", singleKnock);
    run("2 brushing past twice, 3 s apart, stays AVAILABLE", brushingPastTwice);
    run("3 leg-extension reps go ACTIVE within 1.5 s and stay ACTIVE", legExtensionReps);
    run("4 slow reps with 1 s pauses go ACTIVE within a few reps", slowRepsWithPauses);
    run("4b slow smooth reps (constant speed) are seen at the turnarounds", slowSmoothReps);
    run("5 a 4 s stop stays ACTIVE, 6 s goes RESTING", stopFourVersusSix);
    run("6 movement in RESTING goes ACTIVE and resets the timeout", restingResumesAndResetsTimeout);
    run("7 restTimeoutMs after the last movement goes AVAILABLE", timeoutToAvailable);
    run("8 the gravity filter copes with tilting", gravityFollowsTilt);
    run("9 millis() wrapping around", millisWrap);
    std::printf("%d of %d checks passed\n", checks - failures, checks);
    return failures ? EXIT_FAILURE : EXIT_SUCCESS;
}
